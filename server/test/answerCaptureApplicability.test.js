import assert from "node:assert/strict";
import test from "node:test";

// N5 P3: a capture keeps the engine code its replies were judged under, so a
// free offline replay judges them the same way. Pure: no database, no network.
// All passage text is invented.
import { buildCaptureRecord } from "../src/evals/answerCapture.js";
import { replayRecords } from "../src/evals/answerReplay.js";

const OWNER = { engineCode: "2ZR-FE", buildPlant: null, transmissionCode: null, hasVsc: null, hasSmartKey: null };
const page = {
  chunkId: 41,
  documentId: 9001,
  documentTitle: "Synthetic Oil Manual (invented text)",
  originalFilename: "synthetic-oil.pdf",
  pageNumber: 2,
  chunkIndex: 0,
  chunkText: "2ZR-FE engine: oil drain plug 37 N*m",
  scopeAtStart: null,
  scopeVersion: null,
};
const reply = {
  documentSupported: [
    { claim: "The oil drain plug torque is 37 N*m.", sourceId: "S1", evidenceQuote: "2ZR-FE engine: oil drain plug 37 N*m" },
  ],
  generalGuidance: [],
  gaps: [],
};

const record = (applicabilityProfile) => ({
  ...buildCaptureRecord({ caseId: "synthetic-engine-row", question: "q", reply, chunks: [page], applicabilityProfile }),
  line: 2,
});

test("a capture stores the owner's engine code and the chunk's stored scope fields", () => {
  const captured = record(OWNER);

  assert.deepEqual(captured.applicabilityProfile, OWNER);
  assert.equal(captured.captured.verdicts[0].verdict, "accepted");
  assert.ok("scopeAtStart" in captured.chunks[0] && "scopeVersion" in captured.chunks[0]);
  // A capture taken with no profile records none, rather than an empty one.
  assert.equal("applicabilityProfile" in record(null), false);
});

test("a replay judges under the captured engine code, so an unchanged verifier changes nothing", () => {
  const summary = replayRecords([record(OWNER)]);

  assert.equal(summary.verdictChanges.length, 0, JSON.stringify(summary.verdictChanges));
});

test("a record captured before profiles were stored replays with the engine unknown", () => {
  // Captured as accepted under an older verifier; with no stored engine code
  // the engine-scoped figure is now unresolved, and the replay says so.
  const old = record(OWNER);
  delete old.applicabilityProfile;
  const summary = replayRecords([old]);

  assert.equal(summary.verdictChanges.length, 1);
  assert.equal(summary.verdictChanges[0].after, "variant_unresolved");
});
