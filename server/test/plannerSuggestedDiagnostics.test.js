import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import request from "supertest";

// Roadmap PL-2: a symptom or context sentence in the brief is a SUGGESTED
// DIAGNOSTIC ACTION, never a confirmed repair requirement. All text is invented.

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-suggested-diagnostics-"));
process.env.DATABASE_FILE = path.join(tempRoot, "test.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { createApp } = await import("../src/app.js");
const { db } = await import("../src/database.js");
const { checkRepairReadiness, extractRepairTasks } = await import(
  "../src/services/agent/repairTools.js"
);
const { runRepairPlannerAgent } = await import("../src/services/agent/repairPlannerAgent.js");
const { recordPlannerRun } = await import("../src/evals/plannerCaseRunner.js");
const { rederiveRun } = await import("../src/evals/plannerReplay.js");

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const titles = (list) => list.map((entry) => entry.title);
const OIL = "Change the engine oil.";
const SYMPTOM = "They squeal when I brake.";
const PADS_BRIEF = `Replace the front brake pads. ${SYMPTOM}`;

// ---- Which sentences are suggestions ----

for (const sentence of [
  "The brakes squeal when I stop.",
  "The steering shakes at highway speed.",
  "When I brake, the steering wheel shakes.",
  "The water pump is leaking.",
  "Front brakes squeak when stopping.",
  "Grinding noise when braking.",
  "The check engine light came on.",
]) {
  test(`suggested, not a repair: "${sentence}"`, () => {
    const { tasks, suggestedDiagnostics } = extractRepairTasks({ brief: `${OIL} ${sentence}` });
    assert.deepEqual(titles(tasks), [OIL]);
    assert.deepEqual(titles(suggestedDiagnostics), [sentence]);
  });
}

// A real request read as a symptom would vanish from the plan, so anything that
// asks for work, names a failed part, or is unclear stays a repair task.
for (const sentence of [
  "Replace the front brake pads because they squeal.",
  "The brakes squeal and need new pads.",
  "The brakes squeal, so replace the front pads.",
  "The brakes squeal, the rotors are scored.",
  "The brake pads are worn out.",
  "The worn brake pads squeal.",
  "The battery is dead.",
  "The brake pads are due too.",
  "Stop the brake squeal.",
  "My mechanic said to tighten the noisy drive belt.",
  "The knock sensor is bad.",
  "Front brake pads and rotors.",
  "I have to replace the brake pads already.",
  "I bought the brake pads last week.",
]) {
  test(`stays a repair task: "${sentence}"`, () => {
    const { tasks, suggestedDiagnostics } = extractRepairTasks({ brief: `${OIL} ${sentence}` });
    assert.deepEqual(titles(tasks), [OIL, sentence]);
    assert.deepEqual(suggestedDiagnostics, []);
  });
}

// "They need replacing" asks for work on whatever the symptom sentence named.
for (const followUp of [
  "They need replacing.",
  "Fix it.",
  "They need new pads.",
  "Want to fix both this weekend.",
  // No repair verb at all: pointing back is enough.
  "Handle it.",
  "Take care of that.",
  "Do those as well.",
  "Same weekend for both.",
  // "Due" right after the symptom is about the brakes, not the oil.
  "They are overdue.",
]) {
  test(`a request that refers back keeps the symptom a repair task: "${followUp}"`, () => {
    const { tasks, suggestedDiagnostics } = extractRepairTasks({
      brief: `${OIL} The brakes grind. ${followUp}`,
    });
    assert.ok(titles(tasks).includes("The brakes grind."));
    assert.deepEqual(suggestedDiagnostics, []);
  });
}

test("a suggestion has no task id and keeps its hazard and warning unchanged", () => {
  const { tasks, suggestedDiagnostics } = extractRepairTasks({ brief: PADS_BRIEF });
  assert.deepEqual(tasks.map((task) => task.id), [1]);
  assert.equal("id" in suggestedDiagnostics[0], false);
  assert.equal(suggestedDiagnostics[0].safetyCritical, true);
  assert.deepEqual(suggestedDiagnostics[0].safetyFlags, tasks[0].safetyFlags);
});

test("a symptom-only brief keeps its tasks, labelled as suggested diagnostic actions", () => {
  const { tasks, suggestedDiagnostics } = extractRepairTasks({ brief: "The brakes squeal when I stop." });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, 1);
  assert.equal(tasks[0].suggestedDiagnostic, true);
  assert.equal(tasks[0].safetyCritical, true);
  assert.deepEqual(suggestedDiagnostics, []);
});

// ---- Readiness ----

const SATISFIED = {
  tools: { status: "satisfied", required: [], missing: [] },
  parts: { status: "satisfied", required: [], missing: [] },
};

test("a suggestion without a hazard adds a line to readiness and changes nothing else", () => {
  const symptom = "The engine idles rough.";
  const { tasks, suggestedDiagnostics } = extractRepairTasks({ brief: `${OIL} ${symptom}` });
  const base = { tasks, requirements: SATISFIED, evidenceStatus: "facts_verified" };
  const without = checkRepairReadiness(base);
  const withSuggestion = checkRepairReadiness({ ...base, suggestedDiagnostics });
  const line = withSuggestion.gaps.find((gap) => gap.includes(symptom));

  assert.match(line, /suggested diagnostic action/i);
  assert.match(line, /not planned as a repair/i);
  assert.deepEqual({ ...withSuggestion, gaps: without.gaps }, without);
  assert.equal(withSuggestion.level, "almost_ready");
});

// Owner decision, 2026-12-26: a hazard in a suggested action keeps the
// acknowledgment and readiness requirements it had as a task. `asTasks` is the
// task list this brief produced before PL-2.
const PUMP_BRIEF = "Change the oil. The water pump is leaking.";

function pumpBeforeAndAfter({ skillLevel, ackSafety, ownRequirements = SATISFIED }) {
  const { tasks, suggestedDiagnostics } = extractRepairTasks({ brief: PUMP_BRIEF });
  const pump = extractRepairTasks({ brief: "The water pump is leaking." }).tasks[0];
  const asTasks = [...tasks, { ...pump, id: 2, suggestedDiagnostic: undefined }];
  const base = { skillLevel, ackSafety, evidenceStatus: "facts_verified" };

  assert.deepEqual(titles(tasks), ["Change the oil."]);
  assert.deepEqual(titles(suggestedDiagnostics), ["The water pump is leaking."]);
  return {
    before: checkRepairReadiness({ ...base, tasks: asTasks, requirements: ownRequirements }),
    after: checkRepairReadiness({ ...base, tasks, suggestedDiagnostics, requirements: SATISFIED }),
  };
}

const RANK = { not_ready: 0, almost_ready: 1, ready: 2 };

function assertNotRaised({ before, after }) {
  assert.ok(after.score <= before.score, `score rose ${before.score} -> ${after.score}`);
  assert.ok(RANK[after.level] <= RANK[before.level], `level rose ${before.level} -> ${after.level}`);
}

for (const ackSafety of [false, true]) {
  test(`the leaking water pump's hazard counts as it did as a task (acknowledged: ${ackSafety})`, () => {
    // Intermediate skill, so the safety row is the only one the pump touches.
    const { before, after } = pumpBeforeAndAfter({ skillLevel: "intermediate", ackSafety });

    assertNotRaised({ before, after });
    assert.equal(after.score, before.score);
    assert.equal(after.level, before.level);
    assert.equal(after.safetyCritical, true);
    assert.equal(after.safetyAcknowledged, ackSafety);
    assert.deepEqual(after.safetyFlags, before.safetyFlags);
    assert.equal(after.gaps.some((gap) => /Safety-critical work detected/.test(gap)), !ackSafety);
  });
}

// Owner decision, 2026-12-26: the suggestion's difficulty still counts too.
for (const ackSafety of [false, true]) {
  test(`a beginner's score does not rise because the pump is a suggestion (acknowledged: ${ackSafety})`, () => {
    const { before, after } = pumpBeforeAndAfter({ skillLevel: "beginner", ackSafety });

    assertNotRaised({ before, after });
    assert.equal(after.score, before.score);
    assert.ok(after.gaps.some((gap) => /water pump is leaking.*rated intermediate/.test(gap)));
  });
}

// Known to fail: a suggestion is not looked up in the manuals, so tools and
// parts its job would have needed are never found missing.
for (const ackSafety of [false, true]) {
  test(`the pump's own missing tools and parts do not vanish (acknowledged: ${ackSafety})`, { todo: "PL2-requirements" }, () => {
    const ownRequirements = {
      tools: { status: "unmet", required: ["pulley holder"], missing: ["pulley holder"] },
      parts: { status: "unmet", required: ["pump gasket"], missing: ["pump gasket"] },
    };
    assertNotRaised(pumpBeforeAndAfter({ skillLevel: "intermediate", ackSafety, ownRequirements }));
  });
}

test("a symptom-only plan is never more than not ready, even acknowledged and confirmed", () => {
  const { tasks } = extractRepairTasks({ brief: "The brakes squeal when I stop." });

  for (const ackSafety of [false, true]) {
    const result = checkRepairReadiness({
      tasks,
      skillLevel: "advanced",
      ackSafety,
      requirements: SATISFIED,
      evidenceStatus: "facts_verified",
      procedureCompleteness: "confirmed",
    });
    assert.equal(result.level, "not_ready");
    assert.equal(result.score, 0);
    assert.equal(result.safetyCritical, true);
    assert.equal(result.safetyAcknowledged, ackSafety);
    assert.ok(result.safetyFlags.length > 0, "the hazard warning must survive");
    assert.ok(result.gaps.some((gap) => /no repair was named/i.test(gap)));
    assert.equal(result.gaps.some((gap) => /Safety-critical work detected/.test(gap)), !ackSafety);
  }
});

// ---- A whole run ----

const chunk = {
  documentId: 7,
  pageNumber: 4,
  chunkIndex: 1,
  chunkText: "Front brake pad replacement: torque the front brake caliper bolts to 25 ft-lb.",
  documentTitle: "Invented Brake Guide",
  originalFilename: "invented.pdf",
};

function scriptedModel(claimTaskId = 1) {
  let turn = 0;
  return async function* streamTurn() {
    turn += 1;
    if (turn === 1) {
      yield {
        type: "function_call",
        callId: "search",
        name: "search_repair_docs",
        arguments: { taskId: 1, query: "front brake" },
      };
      return;
    }
    const claim = "torque the front brake caliper bolts to 25 ft-lb";
    yield {
      type: "function_call",
      callId: "finalize",
      name: "finalize_repair_plan",
      arguments: {
        claims: [
          {
            taskId: claimTaskId,
            kind: "numeric_spec",
            claim,
            sourceId: "S1",
            evidenceQuote: `Front brake pad replacement: ${claim}.`,
          },
        ],
      },
    };
  };
}

const run = (brief, claimTaskId) =>
  runRepairPlannerAgent(
    { brief, skillLevel: "beginner" },
    { streamTurn: scriptedModel(claimTaskId), retrieve: async () => [chunk], isAiConfigured: true }
  );

test("suggestions and their warnings appear in every output, and never as an item", async () => {
  // A non-critical repair, so the brake warning can only come from the suggestion.
  const { artifacts, text } = await run(`${OIL} The brakes squeal when I stop.`);
  const symptom = "The brakes squeal when I stop.";
  const warning = "Brake work affects stopping safety";

  assert.deepEqual(titles(artifacts.tasks), [OIL]);
  assert.deepEqual(titles(artifacts.suggestedDiagnostics), [symptom]);
  assert.equal(artifacts.readiness.safetyCritical, true);
  assert.ok(artifacts.planRunId, "the suggestion's hazard must be acknowledgeable");
  assert.deepEqual(artifacts.checklist.map((item) => item.task), [OIL]);
  assert.deepEqual(artifacts.checklistDraft.items, [{ text: OIL }]);
  assert.equal(artifacts.checklistDraft.title, OIL);

  for (const [name, output] of Object.entries({
    text,
    notes: artifacts.checklistDraft.notes,
    handoff: artifacts.handoffNotes.mechanicHandoff,
  })) {
    assert.match(output, /Suggested diagnostic actions/, name);
    assert.ok(output.includes(symptom), name);
    assert.ok(output.includes(warning), name);
  }

  const requested = artifacts.handoffNotes.mechanicHandoff.split("Suggested diagnostic actions")[0];
  assert.equal(requested.includes(symptom), false, "a symptom is not requested work");
  assert.equal(artifacts.handoffNotes.maintenanceLogEntry.includes(symptom), false);
});

test("a claim cannot attach to a suggestion", async () => {
  // The suggestion would have been task 2 before PL-2.
  const result = await run(PADS_BRIEF, 2);
  assert.equal(result.status, "error");
  assert.equal(result.reason, "invalid_final_contract");
});

test("a symptom-only plan labels its task in every output and stays not ready", async () => {
  const { artifacts, text } = await run("The front brakes squeal when I stop.");
  const label = "Suggested diagnostic action: The front brakes squeal when I stop.";

  assert.ok(text.includes(label));
  assert.ok(artifacts.checklistDraft.notes.includes(label));
  assert.deepEqual(artifacts.checklistDraft.items, [{ text: label }]);
  assert.equal(artifacts.checklist[0].task, label);
  assert.ok(artifacts.handoffNotes.mechanicHandoff.includes(label));
  assert.ok(artifacts.handoffNotes.maintenanceLogEntry.includes(label));
  assert.equal(artifacts.readiness.level, "not_ready");
  assert.ok(artifacts.planRunId, "its hazard still has an acknowledgment");
});

test("a suggestion's hazard is acknowledged through the route, and the suggestion line stays", async () => {
  const { artifacts } = await run(`${OIL} ${SYMPTOM.replace("They", "The brakes")}`);
  assert.equal(artifacts.readiness.safetyAcknowledged, false);
  const response = await request(createApp())
    .post(`/api/repair-plan/${artifacts.planRunId}/safety-acknowledgment`)
    .send({ acknowledged: true })
    .expect(200);

  assert.equal(response.body.readiness.safetyAcknowledged, true);
  assert.equal(response.body.readiness.score, artifacts.readiness.score + 20);
  assert.ok(response.body.readiness.gaps.some((gap) => gap.includes("The brakes squeal when I brake.")));
});

test("a recorded run keeps its suggestions, so an offline replay rebuilds the same text", async () => {
  const record = await recordPlannerRun(
    { scenarioId: "invented", request: { brief: PADS_BRIEF, skillLevel: "beginner" } },
    {
      runAgent: runRepairPlannerAgent,
      extractTasks: extractRepairTasks,
      streamTurn: scriptedModel(),
      retrieve: async () => [chunk],
    }
  );

  assert.deepEqual(titles(record.suggestedDiagnostics), [SYMPTOM]);
  const replayed = rederiveRun(record);
  assert.equal(replayed.text, record.outputs.text);
  assert.ok(replayed.draftNotes.includes(SYMPTOM));

  // A capture made before PL-2 has no such field and still replays.
  delete record.suggestedDiagnostics;
  assert.equal(rederiveRun(record).text.includes(SYMPTOM), false);
});
