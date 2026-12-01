import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import request from "supertest";

// Codex review of PR #211, findings 1 and 2: an archive that lands WHILE a
// request is waiting on a model. Each archive here is made by a separate CLI
// process (`npm run library:archive -- --apply`), exactly as the owner would
// make one while the app runs, and each happens at a deterministic point: inside
// the injected model call itself, so there is no timing to race.
//
//   Finding 1: retrieval waits on the query embedding and on the reranker. A
//   document archived during either wait must not be in what retrieval returns.
//
//   Finding 2: Ask, the planner, and procedure suggestions wait on the model
//   after retrieval. If ANY document the model was shown is archived during
//   that wait, the whole result is discarded (removing only a citation would
//   leave the passage's influence on the text) and the owner is told to try
//   again. Nothing calls the model a second time on its own.

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(serverRoot, "src", "scripts", "libraryArchive.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-race-"));
process.env.DATABASE_FILE = path.join(tempRoot, "race.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "test-key";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { config } = await import("../src/config.js");
const { db } = await import("../src/database.js");
const { createApp } = await import("../src/app.js");
const { float32ArrayToBuffer } = await import("../src/services/chunkEmbeddingService.js");
const { retrieveRelevantChunks } = await import("../src/services/chunkRetrievalService.js");
const { rebuildDocumentChunksFromPages } = await import("../src/services/documentChunkService.js");
const { askQuestionUsingDocuments } = await import("../src/services/aiAnswerService.js");
const { runRepairPlannerAgent } = await import("../src/services/agent/repairPlannerAgent.js");
const { suggestProceduresForSymptom } = await import("../src/services/procedureSuggestionService.js");
const { SOURCES_CHANGED_MESSAGE } = await import("../src/services/documentArchiveService.js");

createApp(); // runs the migrations and seeds the vehicle

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const vehicleId = db.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
const vector = (index) => {
  const value = new Float32Array(config.openAiEmbeddingDimensions);
  value[index] = 1;
  return value;
};

const TEXT = "Front brake pad replacement: torque the caliper bolts to 25 ft-lb with a torque wrench and install new brake pads.";

function seed(word, vectorIndex) {
  const id = Number(
    db
      .prepare(
        `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, file_path, system, document_type, extraction_status, file_md5)
         VALUES (?, ?, ?, ?, ?, 'Brakes', 'Repair Manual', 'completed', ?)`
      )
      .run(vehicleId, `${word} manual`, `${word}.pdf`, `${word}.pdf`, `server/uploads/${word}.pdf`, `md5-${word}`).lastInsertRowid
  );
  fs.writeFileSync(path.join(process.env.UPLOADS_DIR, `${word}.pdf`), `%PDF-1.4 ${word}`);
  rebuildDocumentChunksFromPages(id, [{ pageNumber: 1, text: `${word} ${TEXT}` }]);
  db.prepare("UPDATE document_chunks SET embedding = ?, embedding_version = ? WHERE document_id = ?").run(
    float32ArrayToBuffer(vector(vectorIndex)),
    config.openAiEmbeddingVersion,
    id
  );
  return id;
}

// One pair per test, so no test depends on another's archive state.
let pairCounter = 0;
function seedPair() {
  pairCounter += 1;
  return {
    target: seed(`target${pairCounter}`, 10 + pairCounter * 2),
    other: seed(`other${pairCounter}`, 11 + pairCounter * 2),
    targetVector: vector(10 + pairCounter * 2),
  };
}

/** Archive or restore from ANOTHER process, synchronously, then return. */
function fromAnotherProcess(action, documentId) {
  const args = [cli, `--${action}`, "--apply", "--document-id", String(documentId)];
  if (action === "archive") args.push("--reason", "archived mid-request");
  const result = spawnSync(process.execPath, args, {
    cwd: serverRoot,
    encoding: "utf8",
    env: { ...process.env, OPENAI_API_KEY: "" },
  });
  assert.equal(result.status, 0, `${action} from the CLI failed: ${result.stderr}${result.stdout}`);
}

const ids = (chunks) => new Set(chunks.map((chunk) => chunk.documentId));
const QUESTION = "brake pad caliper bolts torque";

// --- Finding 1: retrieval ----------------------------------------------------

test("positive control: with no archive, retrieval returns both documents, the vector match first", async () => {
  const { target, other, targetVector } = seedPair();
  const chunks = await retrieveRelevantChunks(QUESTION, {
    createQueryEmbedding: async () => targetVector,
    limit: 50,
    maxChunksPerSource: 0,
  });
  assert.equal(chunks[0].documentId, target);
  assert.ok(ids(chunks).has(other));
});

test("a document archived while the query is being embedded is not returned", async () => {
  const { target, other, targetVector } = seedPair();
  await retrieveRelevantChunks(QUESTION, { createQueryEmbedding: async () => targetVector, limit: 50 }); // warm cache

  const chunks = await retrieveRelevantChunks(QUESTION, {
    createQueryEmbedding: async () => {
      fromAnotherProcess("archive", target);
      return targetVector;
    },
    limit: 50,
    maxChunksPerSource: 0,
  });

  assert.ok(!ids(chunks).has(target), "the archived document came back from a search that was in flight");
  assert.ok(ids(chunks).has(other), "the rest of the library is still searched");
});

test("a document archived while the reranker runs is not returned, and its slot is refilled from the pool", async () => {
  const { target, other, targetVector } = seedPair();
  const chunks = await retrieveRelevantChunks(QUESTION, {
    createQueryEmbedding: async () => targetVector,
    rerankEnabled: true,
    rerankCandidateLimit: 50,
    rerank: async (_question, pool) => {
      fromAnotherProcess("archive", target);
      return pool;
    },
    limit: 50,
    maxChunksPerSource: 0,
  });

  assert.ok(!ids(chunks).has(target), "the archived document survived the rerank wait");
  assert.ok(ids(chunks).has(other));
});

test("a document restored while the query is being embedded is searched again", async () => {
  const { target, targetVector } = seedPair();
  fromAnotherProcess("archive", target);

  const chunks = await retrieveRelevantChunks(QUESTION, {
    createQueryEmbedding: async () => {
      fromAnotherProcess("restore", target);
      return targetVector;
    },
    limit: 50,
    maxChunksPerSource: 0,
  });

  assert.equal(chunks[0].documentId, target, "restore takes effect for the search in flight, too");
});

// --- Finding 2: Ask ----------------------------------------------------------

function retrieveFor(targetVector) {
  return (question, options) =>
    retrieveRelevantChunks(question, { ...options, createQueryEmbedding: async () => targetVector, maxChunksPerSource: 0 });
}

/** An evidence reply citing exactly the given source ids, each quoting its own chunk. */
function evidenceReply(chunks, sourceIds) {
  return {
    documentSupported: sourceIds.map((sourceId) => ({
      claim: "Torque the caliper bolts to 25 ft-lb with a torque wrench.",
      sourceId,
      evidenceQuote: "torque the caliper bolts to 25 ft-lb with a torque wrench",
    })),
    generalGuidance: [],
    gaps: [],
  };
}

async function rejectsAsChanged(promise) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, "sources_changed");
    assert.equal(error.status, 409);
    assert.equal(error.message, SOURCES_CHANGED_MESSAGE);
    return true;
  });
}

test("Ask (evidence contract): a source archived while the model answers discards the whole answer", async () => {
  const { target, targetVector } = seedPair();
  let calls = 0;

  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      retrieveChunks: retrieveFor(targetVector),
      isSourceAvailable: () => true,
      generateEvidenceAnswer: async ({ chunks }) => {
        calls += 1;
        assert.equal(chunks[0].documentId, target);
        fromAnotherProcess("archive", target);
        return evidenceReply(chunks, ["S1"]);
      },
    })
  );
  assert.equal(calls, 1, "no automatic second model call");
});

test("Ask (evidence contract): an archived source the answer does NOT cite still discards it", async () => {
  const { target, targetVector } = seedPair();

  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      retrieveChunks: retrieveFor(targetVector),
      isSourceAvailable: () => true,
      generateEvidenceAnswer: async ({ chunks }) => {
        // Cite only a passage from another document; the archived one was shown, not cited.
        const otherIndex = chunks.findIndex((chunk) => chunk.documentId !== target);
        assert.ok(otherIndex >= 0 && chunks.some((chunk) => chunk.documentId === target));
        fromAnotherProcess("archive", target);
        return evidenceReply(chunks, [`S${otherIndex + 1}`]);
      },
    })
  );
});

test("Ask (legacy prose path): a source archived while the model writes discards the answer", async () => {
  const { target, targetVector } = seedPair();

  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      evidenceContract: false,
      retrieveChunks: retrieveFor(targetVector),
      isSourceAvailable: () => true,
      generateAnswerText: async () => {
        fromAnotherProcess("archive", target);
        return "Torque the caliper bolts to 25 ft-lb.";
      },
    })
  );
});

test("positive control: archiving a document the model was NOT shown leaves the answer alone", async () => {
  const { targetVector } = seedPair();
  const bystander = seed("bystander", 300);
  // The bystander's text matches no query term, so keyword ranking skips it.
  db.prepare("UPDATE document_chunks SET chunk_text = 'unrelated wiper motor text' WHERE document_id = ?").run(bystander);

  const result = await askQuestionUsingDocuments(QUESTION, {
    retrieveChunks: retrieveFor(targetVector),
    isSourceAvailable: () => true,
    generateEvidenceAnswer: async ({ chunks }) => {
      assert.ok(!chunks.some((chunk) => chunk.documentId === bystander));
      fromAnotherProcess("archive", bystander);
      return evidenceReply(chunks, ["S1"]);
    },
  });

  assert.equal(result.status, "answered");
  assert.ok(result.citations.length > 0);
});

test("POST /api/ask turns a mid-answer archive into a 409 with the retry message", async () => {
  const { target, targetVector } = seedPair();
  const app = createApp({
    askQuestion: (question, options) =>
      askQuestionUsingDocuments(question, {
        ...options,
        retrieveChunks: retrieveFor(targetVector),
        isSourceAvailable: () => true,
        generateEvidenceAnswer: async ({ chunks }) => {
          fromAnotherProcess("archive", target);
          return evidenceReply(chunks, ["S1"]);
        },
      }),
  });

  const response = await request(app).post("/api/ask").send({ question: QUESTION });
  assert.equal(response.status, 409);
  assert.equal(response.body.error, SOURCES_CHANGED_MESSAGE);
  assert.equal(response.body.citations, undefined, "nothing from the discarded answer is sent");
});

// --- Finding 2: Repair Planner -----------------------------------------------

const PLAN_CLAIM = {
  taskId: 1,
  kind: "numeric_spec",
  claim: "torque the caliper bolts to 25 ft-lb with a torque wrench",
  sourceId: "S1",
  evidenceQuote: "torque the caliper bolts to 25 ft-lb with a torque wrench",
};

function scriptedPlanner({ beforeFinalize }) {
  let turn = 0;
  return async function* streamTurn() {
    turn += 1;
    if (turn === 1) {
      yield { type: "function_call", callId: "call_search", name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
      return;
    }
    beforeFinalize?.();
    yield { type: "function_call", callId: "call_finalize", name: "finalize_repair_plan", arguments: { claims: [PLAN_CLAIM] } };
  };
}

function recordingPlanRuns() {
  const saved = { drafts: 0, runs: 0 };
  return {
    saved,
    save: () => {
      saved.runs += 1;
      return "run-1";
    },
    saveChecklistDraft: () => {
      saved.drafts += 1;
      return "draft-1";
    },
  };
}

async function runPlanner({ targetVector, beforeFinalize, planRuns }) {
  const events = [];
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner", availableTools: "torque wrench", availableParts: "brake pads" },
    {
      streamTurn: scriptedPlanner({ beforeFinalize }),
      retrieve: (question, options) =>
        retrieveRelevantChunks(question, { ...options, createQueryEmbedding: async () => targetVector }),
      isAiConfigured: true,
      emit: (event) => events.push(event),
      planRuns,
    }
  );
  return { result, events };
}

test("positive control: the scripted planner run completes and saves a checklist draft", async () => {
  const { targetVector } = seedPair();
  const planRuns = recordingPlanRuns();
  const { result } = await runPlanner({ targetVector, planRuns });
  assert.equal(result.status, "completed");
  assert.equal(planRuns.saved.drafts, 1);
});

test("Repair Planner: a source archived between turns fails the run before readiness or a draft", async () => {
  const { target, targetVector } = seedPair();
  const planRuns = recordingPlanRuns();
  const { result, events } = await runPlanner({
    targetVector,
    planRuns,
    beforeFinalize: () => fromAnotherProcess("archive", target),
  });

  assert.equal(result.status, "error");
  assert.equal(result.reason, "sources_changed");
  assert.equal(planRuns.saved.drafts, 0, "no checklist draft from a run whose evidence was archived");
  assert.equal(planRuns.saved.runs, 0);
  assert.ok(!events.some((event) => event.type === "done"), "no done frame");
  const error = events.find((event) => event.type === "error");
  assert.equal(error.message, SOURCES_CHANGED_MESSAGE);
});

// --- Finding 2: procedure suggestions -----------------------------------------

const symptom = { title: "Brake pad caliper bolts torque", description: "", suspectedCauses: "", system: "Brakes" };
const candidates = [{ id: 1, title: "Replace front brake pads", description: "brake pad caliper bolts", system: "Brakes", steps: "" }];

test("procedure suggestions: a source archived while the model ranks (then fails) is not served by the fallback", async () => {
  seedPair();
  await assert.rejects(
    suggestProceduresForSymptom(symptom, candidates, {
      isAiConfigured: true,
      generateSuggestions: async ({ chunks }) => {
        fromAnotherProcess("archive", chunks[0].documentId);
        throw new Error("model failed");
      },
    }),
    (error) => error.code === "sources_changed"
  );
});

test("procedure suggestions: a source archived while the model ranks discards the model's answer", async () => {
  seedPair();
  await assert.rejects(
    suggestProceduresForSymptom(symptom, candidates, {
      isAiConfigured: true,
      generateSuggestions: async ({ chunks }) => {
        fromAnotherProcess("archive", chunks[0].documentId);
        return JSON.stringify({ suggestions: [{ procedureId: 1, reason: "fits", sourceIds: ["S1"] }] });
      },
    }),
    (error) => error.code === "sources_changed"
  );
});

test("positive control: suggestions with no archive still answer", async () => {
  seedPair();
  const result = await suggestProceduresForSymptom(symptom, candidates, { isAiConfigured: false });
  assert.equal(result.mode, "deterministic");
  assert.ok(result.citations.length > 0);
});

test("Repair Planner: an archive during a turn stops the run there, with no further model turn", async () => {
  const { target, targetVector } = seedPair();
  let turns = 0;
  const events = [];
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner" },
    {
      streamTurn: async function* () {
        turns += 1;
        if (turns === 2) fromAnotherProcess("archive", target);
        // Keep searching: without the per-turn check the run would go on to turn 3.
        yield { type: "function_call", callId: `call_${turns}`, name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
      },
      retrieve: (question, options) => retrieveRelevantChunks(question, { ...options, createQueryEmbedding: async () => targetVector }),
      isAiConfigured: true,
      emit: (event) => events.push(event),
      planRuns: recordingPlanRuns(),
    }
  );
  assert.equal(result.reason, "sources_changed");
  assert.equal(turns, 2, "no paid turn after the archive was seen");
});

test("Repair Planner: an archive during a tool that runs after the finalizer is caught before readiness", async () => {
  const { target, targetVector } = seedPair();
  const planRuns = recordingPlanRuns();
  let turn = 0;
  let retrievals = 0;
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner", availableTools: "torque wrench" },
    {
      streamTurn: async function* () {
        turn += 1;
        if (turn === 1) {
          yield { type: "function_call", callId: "s1", name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
          return;
        }
        yield { type: "function_call", callId: "f1", name: "finalize_repair_plan", arguments: { claims: [PLAN_CLAIM] } };
        yield { type: "function_call", callId: "s2", name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
      },
      retrieve: async (question, options) => {
        retrievals += 1;
        if (retrievals === 2) fromAnotherProcess("archive", target);
        return retrieveRelevantChunks(question, { ...options, createQueryEmbedding: async () => targetVector });
      },
      isAiConfigured: true,
      planRuns,
    }
  );
  assert.equal(result.reason, "sources_changed");
  assert.equal(planRuns.saved.drafts, 0);
});

test("GET /api/symptoms/:id/suggested-procedures turns a mid-ranking archive into a 409 with the retry message", async () => {
  seedPair();
  const express = (await import("express")).default;
  const { createSymptomsRouter } = await import("../src/routes/symptoms.js");
  const symptomId = Number(
    db
      .prepare("INSERT INTO symptoms (vehicle_id, title, description, system) VALUES (?, 'Brake pad caliper bolts torque', '', 'Brakes')")
      .run(vehicleId).lastInsertRowid
  );
  db.prepare("INSERT INTO procedures (vehicle_id, title, system, steps) VALUES (?, 'Replace front brake pads', 'Brakes', 'brake pad caliper bolts')").run(
    vehicleId
  );
  const app = express().use(
    "/api/symptoms",
    createSymptomsRouter({
      suggestProcedures: (symptomRecord, candidateList) =>
        suggestProceduresForSymptom(symptomRecord, candidateList, {
          isAiConfigured: true,
          generateSuggestions: async ({ chunks }) => {
            fromAnotherProcess("archive", chunks[0].documentId);
            throw new Error("model failed");
          },
        }),
    })
  );

  const response = await request(app).get(`/api/symptoms/${symptomId}/suggested-procedures`);
  assert.equal(response.status, 409);
  assert.equal(response.body.error, SOURCES_CHANGED_MESSAGE);
  assert.equal(response.body.suggestions, undefined);
});

// --- Follow-up review of fc32b95 ------------------------------------------------
//
// The contract (docs/library-archive.md, "Requests in progress"):
//   - retrieval drops, at its final step, any candidate whose document is
//     archived or deleted at that moment;
//   - an AI request reads a watermark (the library generation) before it reads
//     any evidence; archive, restore, and delete are all events in the log;
//   - the result is published only if none of the documents it retrieved has an
//     event after the watermark (or is archived now), checked INSIDE the write
//     transaction that hands the result over, so no process can commit between
//     the check and the hand-off.

const { DatabaseSync } = await import("node:sqlite");
const { withTransaction } = await import("../src/database.js");
const { loadChunkEmbeddingCache } = await import("../src/services/chunkEmbeddingService.js");
const { deleteDocument } = await import("../src/services/documentService.js");
const archiveService = await import("../src/services/documentArchiveService.js");

/** True when another connection cannot start a write right now (the lock is held). */
function writeLockIsHeld() {
  const otherConnection = new DatabaseSync(process.env.DATABASE_FILE);
  try {
    otherConnection.exec("PRAGMA busy_timeout = 0");
    otherConnection.exec("BEGIN IMMEDIATE");
    otherConnection.exec("ROLLBACK");
    return false;
  } catch (error) {
    return /locked|busy/i.test(String(error.message));
  } finally {
    otherConnection.close();
  }
}

test("a document archived between the vector-cache read and the keyword read is not returned", async () => {
  const { target, other, targetVector } = seedPair();
  let cacheReads = 0;
  const chunks = await retrieveRelevantChunks(QUESTION, {
    createQueryEmbedding: async () => targetVector,
    loadEmbeddingCache: () => {
      const rows = loadChunkEmbeddingCache();
      cacheReads += 1;
      // The read that feeds ranking is the one after the embedding wait.
      if (cacheReads === 2) fromAnotherProcess("archive", target);
      return rows;
    },
    limit: 50,
    maxChunksPerSource: 0,
  });

  assert.equal(cacheReads, 2, "the archive happened between the two ranking reads");
  assert.ok(!ids(chunks).has(target), "the vector candidate of an archived document survived fusion");
  assert.ok(ids(chunks).has(other));
});

test("Ask: a source archived AND restored while the model answers still discards the answer", async () => {
  const { target, targetVector } = seedPair();
  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      retrieveChunks: retrieveFor(targetVector),
      isSourceAvailable: () => true,
      generateEvidenceAnswer: async ({ chunks }) => {
        fromAnotherProcess("archive", target);
        fromAnotherProcess("restore", target);
        return evidenceReply(chunks, ["S1"]);
      },
    })
  );
});

test("Ask: a source permanently deleted while the model answers discards the answer, and the delete is logged", async () => {
  const { target, targetVector } = seedPair();
  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      retrieveChunks: retrieveFor(targetVector),
      isSourceAvailable: () => true,
      generateEvidenceAnswer: async ({ chunks }) => {
        await deleteDocument(db.prepare("SELECT * FROM documents WHERE id = ?").get(target));
        return evidenceReply(chunks, ["S1"]);
      },
    })
  );
  const events = db.prepare("SELECT action FROM document_archive_log WHERE document_id = ? ORDER BY id").all(target);
  assert.deepEqual(events.map((event) => event.action), ["delete"]);
});

test("POST /api/ask: an archive committed after the service's last check, before publication, is a 409", async () => {
  const { target, targetVector } = seedPair();
  const app = createApp({
    askQuestion: async (question, options) => {
      const result = await askQuestionUsingDocuments(question, {
        ...options,
        retrieveChunks: retrieveFor(targetVector),
        isSourceAvailable: () => true,
        generateEvidenceAnswer: async ({ chunks }) => evidenceReply(chunks, ["S1"]),
      });
      assert.equal(result.status, "answered", "the service itself saw no change");
      fromAnotherProcess("archive", target); // between the last check and the hand-off
      return result;
    },
  });

  const response = await request(app).post("/api/ask").send({ question: QUESTION });
  assert.equal(response.status, 409);
  assert.equal(response.body.error, SOURCES_CHANGED_MESSAGE);
});

test("the publication hand-off runs inside the write lock, so no process can commit during it", () => {
  const guard = archiveService.createSourceGuard(db, { withTransaction });
  let heldDuringHandOff = null;
  guard.publish(() => {
    heldDuringHandOff = writeLockIsHeld();
  });
  assert.equal(heldDuringHandOff, true);
  assert.equal(writeLockIsHeld(), false, "released afterwards");
});

test("Repair Planner: readiness, the plan run and the checklist draft are saved inside the write lock", async () => {
  const { targetVector } = seedPair();
  const lockSeen = [];
  const planRuns = {
    save: () => {
      lockSeen.push(writeLockIsHeld());
      return "run-1";
    },
    saveChecklistDraft: () => {
      lockSeen.push(writeLockIsHeld());
      return "draft-1";
    },
  };
  const { result } = await runPlanner({ targetVector, planRuns });
  assert.equal(result.status, "completed");
  assert.ok(lockSeen.length >= 1 && lockSeen.every(Boolean), `lock held at every save: ${lockSeen}`);
});

test("Repair Planner: a source archived and restored between turns fails the run", async () => {
  const { target, targetVector } = seedPair();
  const planRuns = recordingPlanRuns();
  const { result } = await runPlanner({
    targetVector,
    planRuns,
    beforeFinalize: () => {
      fromAnotherProcess("archive", target);
      fromAnotherProcess("restore", target);
    },
  });
  assert.equal(result.reason, "sources_changed");
  assert.equal(planRuns.saved.drafts, 0);
});

test("GET suggested-procedures: an archive committed after the service returns, before publication, is a 409", async () => {
  seedPair();
  const express = (await import("express")).default;
  const { createSymptomsRouter } = await import("../src/routes/symptoms.js");
  const symptomId = Number(
    db
      .prepare("INSERT INTO symptoms (vehicle_id, title, description, system) VALUES (?, 'Brake pad caliper bolts torque', '', 'Brakes')")
      .run(vehicleId).lastInsertRowid
  );
  db.prepare("INSERT INTO procedures (vehicle_id, title, system, steps) VALUES (?, 'Replace the front brake pads', 'Brakes', 'brake pad caliper bolts')").run(
    vehicleId
  );
  const app = express().use(
    "/api/symptoms",
    createSymptomsRouter({
      suggestProcedures: async (symptomRecord, candidateList, options) => {
        const result = await suggestProceduresForSymptom(symptomRecord, candidateList, { ...options, isAiConfigured: false });
        assert.ok(result.citations.length > 0);
        fromAnotherProcess("archive", result.citations[0].documentId);
        return result;
      },
    })
  );

  const response = await request(app).get(`/api/symptoms/${symptomId}/suggested-procedures`);
  assert.equal(response.status, 409);
  assert.equal(response.body.error, SOURCES_CHANGED_MESSAGE);
});

test("Ask: a passage from a document archived BEFORE the request (a stale source) is never published", async () => {
  const { target } = seedPair();
  fromAnotherProcess("archive", target);
  const stale = db.prepare("SELECT id, document_id, page_number, chunk_index, chunk_text FROM document_chunks WHERE document_id = ?").get(target);
  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      // A retriever that did not filter (a stale cache, a future bug): the guard still refuses it.
      retrieveChunks: async () => [
        {
          chunkId: stale.id,
          documentId: target,
          pageNumber: stale.page_number,
          chunkIndex: stale.chunk_index,
          chunkText: stale.chunk_text,
          documentTitle: "stale",
          retrievalMode: "hybrid",
          semanticScore: 0.9,
          totalQueryTerms: 1,
          chunkMatchedTerms: 1,
        },
      ],
      isSourceAvailable: () => true,
      generateEvidenceAnswer: async ({ chunks }) => evidenceReply(chunks, ["S1"]),
    })
  );
});

// --- Review of 76aabd5 ------------------------------------------------------------

test("the reranker is never sent a passage from a document archived before it is called", async () => {
  const { target, other, targetVector } = seedPair();
  let cacheReads = 0;
  let sentToReranker = null;
  const chunks = await retrieveRelevantChunks(QUESTION, {
    createQueryEmbedding: async () => targetVector,
    loadEmbeddingCache: () => {
      const rows = loadChunkEmbeddingCache();
      cacheReads += 1;
      if (cacheReads === 2) fromAnotherProcess("archive", target); // committed before the reranker is called
      return rows;
    },
    rerankEnabled: true,
    rerankCandidateLimit: 50,
    rerank: async (_question, pool) => {
      sentToReranker = ids(pool);
      return pool;
    },
    limit: 50,
    maxChunksPerSource: 0,
  });

  assert.ok(sentToReranker, "the reranker ran");
  assert.ok(!sentToReranker.has(target), "the model must not rank an archived passage");
  assert.ok(sentToReranker.has(other));
  assert.ok(!ids(chunks).has(target));
});

test("Ask with reranking: a source the reranker was shown, archived during the rerank, rejects the request before the answer model", async () => {
  const { targetVector } = seedPair();
  let answerCalls = 0;
  let archivedFromPool = null;
  await rejectsAsChanged(
    askQuestionUsingDocuments(QUESTION, {
      retrieveChunks: (question, options) =>
        retrieveRelevantChunks(question, {
          ...options,
          createQueryEmbedding: async () => targetVector,
          maxChunksPerSource: 0,
          rerankEnabled: true,
          rerankCandidateLimit: 50,
          rerank: async (_question, pool) => {
            assert.ok(pool.length > 8, "the pool is wider than the answer's passages");
            // The LOWEST-ranked candidate: it will not be among the 8 returned,
            // but the reranker saw it and it shaped the order of the rest.
            archivedFromPool = pool[pool.length - 1].documentId;
            fromAnotherProcess("archive", archivedFromPool);
            return pool;
          },
        }),
      isSourceAvailable: () => true,
      generateEvidenceAnswer: async ({ chunks }) => {
        answerCalls += 1;
        return evidenceReply(chunks, ["S1"]);
      },
    })
  );
  assert.ok(archivedFromPool);
  assert.equal(answerCalls, 0, "no paid answer call after the ranking was invalidated");
});

test("Repair Planner: a source archived while a tool runs is caught BEFORE the next model call", async () => {
  const { target, targetVector } = seedPair();
  let turns = 0;
  let retrievals = 0;
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner" },
    {
      streamTurn: async function* () {
        turns += 1;
        yield { type: "function_call", callId: `call_${turns}`, name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
      },
      retrieve: async (question, options) => {
        retrievals += 1;
        // The second search runs after turn 2's post-call check; the passage
        // registered by the first search is archived while it runs.
        if (retrievals === 2) fromAnotherProcess("archive", target);
        return retrieveRelevantChunks(question, { ...options, createQueryEmbedding: async () => targetVector });
      },
      isAiConfigured: true,
      planRuns: recordingPlanRuns(),
    }
  );
  assert.equal(result.reason, "sources_changed");
  assert.equal(turns, 2, "turn 3 would have sent the archived passage to the model");
});

test("Repair Planner with reranking: a pool document archived during a search's rerank stops the run before the next model call", async () => {
  const { targetVector } = seedPair();
  let turns = 0;
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner" },
    {
      streamTurn: async function* () {
        turns += 1;
        yield { type: "function_call", callId: `call_${turns}`, name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
      },
      retrieve: (question, options) =>
        retrieveRelevantChunks(question, {
          ...options,
          createQueryEmbedding: async () => targetVector,
          rerankEnabled: true,
          rerankCandidateLimit: 50,
          rerank: async (_question, pool) => {
            // The lowest-ranked pool passage: not returned, but it shaped the order.
            fromAnotherProcess("archive", pool[pool.length - 1].documentId);
            return pool;
          },
        }),
      isAiConfigured: true,
      planRuns: recordingPlanRuns(),
    }
  );
  assert.equal(result.reason, "sources_changed");
  assert.equal(turns, 1, "no model call after a ranking was invalidated");
});

// --- Review of 4accb85: a source change inside a planner tool ends the run at once --

function rerankingRetrieve(targetVector, onRerank) {
  return (question, options) =>
    retrieveRelevantChunks(question, {
      ...options,
      createQueryEmbedding: async () => targetVector,
      rerankEnabled: true,
      rerankCandidateLimit: 50,
      rerank: async (_question, pool) => {
        onRerank(pool);
        return pool;
      },
    });
}

test("Repair Planner: a source change caught by one search stops the run before a second search in the same turn", async () => {
  const { targetVector } = seedPair();
  let reranks = 0;
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner" },
    {
      streamTurn: async function* () {
        yield { type: "function_call", callId: "search_a", name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
        yield { type: "function_call", callId: "search_b", name: "search_repair_docs", arguments: { taskId: 1, query: `${QUESTION} pads` } };
      },
      retrieve: rerankingRetrieve(targetVector, (pool) => {
        reranks += 1;
        if (reranks === 1) fromAnotherProcess("archive", pool[pool.length - 1].documentId);
      }),
      isAiConfigured: true,
      planRuns: recordingPlanRuns(),
    }
  );
  assert.equal(result.reason, "sources_changed");
  assert.equal(reranks, 1, "the second search (and its paid rerank) must not run");
});

test("Repair Planner: a source change on the final allowed turn is reported as a source change, not a turn limit", async () => {
  const { targetVector } = seedPair();
  const events = [];
  const result = await runRepairPlannerAgent(
    { brief: "Replace the front brake pads.", skillLevel: "beginner" },
    {
      maxTurns: 1,
      streamTurn: async function* () {
        yield { type: "function_call", callId: "search_last", name: "search_repair_docs", arguments: { taskId: 1, query: QUESTION } };
      },
      retrieve: rerankingRetrieve(targetVector, (pool) => fromAnotherProcess("archive", pool[pool.length - 1].documentId)),
      isAiConfigured: true,
      emit: (event) => events.push(event),
      planRuns: recordingPlanRuns(),
    }
  );
  assert.equal(result.reason, "sources_changed");
  assert.equal(events.find((event) => event.type === "error").message, SOURCES_CHANGED_MESSAGE);
});
