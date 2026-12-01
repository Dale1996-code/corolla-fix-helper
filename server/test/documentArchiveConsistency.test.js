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
const { SOURCES_ARCHIVED_MESSAGE } = await import("../src/services/documentArchiveService.js");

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

async function rejectsAsArchived(promise) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, "sources_archived");
    assert.equal(error.status, 409);
    assert.equal(error.message, SOURCES_ARCHIVED_MESSAGE);
    return true;
  });
}

test("Ask (evidence contract): a source archived while the model answers discards the whole answer", async () => {
  const { target, targetVector } = seedPair();
  let calls = 0;

  await rejectsAsArchived(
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

  await rejectsAsArchived(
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

  await rejectsAsArchived(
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
  assert.equal(response.body.error, SOURCES_ARCHIVED_MESSAGE);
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
  assert.equal(result.reason, "sources_archived");
  assert.equal(planRuns.saved.drafts, 0, "no checklist draft from a run whose evidence was archived");
  assert.equal(planRuns.saved.runs, 0);
  assert.ok(!events.some((event) => event.type === "done"), "no done frame");
  const error = events.find((event) => event.type === "error");
  assert.equal(error.message, SOURCES_ARCHIVED_MESSAGE);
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
    (error) => error.code === "sources_archived"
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
    (error) => error.code === "sources_archived"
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
  assert.equal(result.reason, "sources_archived");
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
  assert.equal(result.reason, "sources_archived");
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
  assert.equal(response.body.error, SOURCES_ARCHIVED_MESSAGE);
  assert.equal(response.body.suggestions, undefined);
});
