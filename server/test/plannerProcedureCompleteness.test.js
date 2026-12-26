import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// Roadmap PL-1 (planner-eval spec decision D6): checked facts are not a
// complete procedure. The verifier can prove that a sentence is printed on a
// page; it cannot prove that no step was left out. So no run may report the
// procedure as confirmed or reach `ready`, however many facts it verified.
//
// The first test is the measured case (spec Appendix A, probe A1), through the
// REAL agent and verifier with a scripted model and invented text: one step of
// four, plus grounded "no tools" and "no parts" statements. It used to read
// `verified`, 100, `ready`.

const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-planner-completeness-"));
process.env.DATABASE_FILE = path.join(scratchRoot, "completeness.db");
process.env.UPLOADS_DIR = path.join(scratchRoot, "uploads");
process.env.OPENAI_API_KEY = "";
process.env.NETWORK_MODE = "0";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { db } = await import("../src/database.js");
const { runRepairPlannerAgent } = await import("../src/services/agent/repairPlannerAgent.js");
const { checkRepairReadiness } = await import("../src/services/agent/repairTools.js");
const { createPlanRunStore } = await import("../src/services/agent/planRunStore.js");
const { createKeywordRetriever } = await import("../src/evals/fixtures/plannerMiniCorpora.js");
const { LAYER_CORPORA } = await import("../src/evals/fixtures/plannerLayerCorpora.js");
const { createScriptedModel, finalizeCall, searchCall, sourceIdFor } = await import(
  "../src/evals/plannerScriptedModel.js"
);

after(() => {
  db.close();
  fs.rmSync(scratchRoot, { recursive: true, force: true });
});

const SATISFIED = {
  tools: { status: "satisfied", required: ["screwdriver"], satisfied: ["screwdriver"], missing: [] },
  parts: { status: "satisfied", required: ["filter"], satisfied: ["filter"], missing: [] },
};
const TASK = { id: 1, title: "Replace the cabin filter", difficulty: "beginner", safetyFlags: [] };

const claimFrom = (text, kind) => (input) => ({
  taskId: 1,
  kind,
  claim: text,
  evidenceQuote: text,
  sourceId: sourceIdFor(input, /Step One/),
});

test("one verified step of four reports facts verified, procedure not confirmed, and is not ready", async () => {
  const claims = [
    claimFrom("Empty the glove box and squeeze its sides to let it swing down.", "procedure"),
    claimFrom("This job requires no tools.", "no_required_tools"),
    claimFrom("This job requires no parts other than the filter element.", "no_required_parts"),
  ];
  const model = createScriptedModel([
    [searchCall(1, "glove box")],
    ({ input }) => [finalizeCall(claims.map((build) => build(input)))],
  ]);
  const events = [];
  const result = await runRepairPlannerAgent(
    { brief: "Replace the cabin air filter.", skillLevel: "beginner" },
    {
      streamTurn: model.streamTurn,
      retrieve: createKeywordRetriever(LAYER_CORPORA["one-of-four-steps"]),
      planRuns: createPlanRunStore(),
      isAiConfigured: true,
      emit: (event) => events.push(event),
    }
  );
  const done = events.find((event) => event.type === "done");

  assert.equal(result.status, "completed");
  assert.equal(done.artifacts.evidence.verifiedClaims.length, 3);

  // (a) the facts, and (b) the procedure, reported separately.
  assert.equal(done.evidenceStatus, "facts_verified");
  assert.equal(done.procedureCompleteness, "not_confirmed");
  assert.equal(result.procedureCompleteness, "not_confirmed");

  const { readiness, checklistDraft } = done.artifacts;
  const row = readiness.rubric.find((item) => item.id === "procedure_confirmed");

  assert.equal(readiness.score, 90);
  assert.equal(readiness.level, "almost_ready");
  assert.deepEqual([row.points, row.met], [10, false]);
  assert.match(readiness.gaps.join(" "), /cannot tell whether any steps are missing/i);

  // The saved checklist is permanent, so it carries the same limit.
  assert.match(checklistDraft.notes, /Procedure completeness: not confirmed/);
  assert.match(checklistDraft.description, /facts verified; procedure not confirmed/i);
});

test("no status, acknowledgment, or skill reaches ready while the procedure is not confirmed", () => {
  for (const evidenceStatus of ["facts_verified", "partial", "not_found", "verified", null]) {
    for (const ackSafety of [true, false]) {
      for (const skillLevel of ["beginner", "intermediate", "advanced"]) {
        const readiness = checkRepairReadiness({
          tasks: [TASK],
          skillLevel,
          ackSafety,
          requirements: SATISFIED,
          evidenceStatus,
        });

        assert.notEqual(readiness.level, "ready", `${evidenceStatus} ack=${ackSafety} ${skillLevel}`);
        assert.ok(readiness.score <= 90);
      }
    }
  }
});

test("anything but an explicit confirmation counts as not confirmed", () => {
  const score = (procedureCompleteness) =>
    checkRepairReadiness({
      tasks: [TASK],
      requirements: SATISFIED,
      evidenceStatus: "facts_verified",
      procedureCompleteness: /** @type {any} */ (procedureCompleteness),
    });

  for (const value of [undefined, null, true, "", "complete", "not_confirmed"]) {
    assert.equal(score(value).level, "almost_ready", String(value));
  }
  assert.equal(score("confirmed").level, "ready");
  assert.equal(score("confirmed").score, 100);
});

test("the rubric still adds up to 100", () => {
  const { rubric } = checkRepairReadiness({ tasks: [TASK] });

  assert.equal(rubric.reduce((total, item) => total + item.points, 0), 100);
});
