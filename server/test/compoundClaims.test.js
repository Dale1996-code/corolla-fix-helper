import assert from "node:assert/strict";
import test from "node:test";
import { checkClaimParts, verifyEvidence } from "../src/services/askEvidenceContract.js";

// N4-CC: every part a claim gives a figure to must be named by the quote. The
// accept/reject matrix lives in fixtures/evidenceOracle.js (rows "cc-*"); this
// file pins WHY a claim is refused. Invented text only.

const ONE_ROW = "Oil pan drain plug torque 41 N*m (30 ft.*lbf).";
const THREE_ROWS =
  "Drain plug torque 41 N*m. Filter cap torque 41 N*m. Sensor torque 23 N*m.";

/** @param {string} claim @param {string} text */
function verify(claim, text) {
  return verifyEvidence(
    {
      documentSupported: [{ claim, sourceId: "S1", evidenceQuote: text }],
      generalGuidance: [],
      gaps: [],
    },
    [
      {
        documentId: 1,
        documentTitle: "Invented manual",
        originalFilename: "invented.pdf",
        pageNumber: 1,
        chunkIndex: 0,
        chunkText: text,
      },
    ]
  );
}

test("a part the quote never names is refused as a subject mismatch", () => {
  const result = verify(
    "Tighten the oil pan drain plug to 41 N*m and the oil filter cap to 30 ft-lbf",
    ONE_ROW
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
  assert.equal(result.rejected[0].detail, "part_not_in_quote");
  assert.equal(result.rejected[0].subject, "oil filter cap");
});

test("a part named in the quote, but not by a row printing its figure, is a row mismatch", () => {
  const result = verify("The drain plug torque is 41 N*m; the sensor torque is 41 N*m", THREE_ROWS);

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "row_mismatch");
  assert.equal(result.rejected[0].detail, "part_not_in_row");
  assert.equal(result.rejected[0].subject, "sensor");
});

test("the gap for a refused compound claim never reprints its figures", () => {
  const result = verify(
    "Tighten the oil pan drain plug to 41 N*m and the oil filter cap to 30 ft-lbf",
    ONE_ROW
  );

  assert.equal(result.gaps.length, 1);
  assert.match(result.gaps[0], /every part named/);
  assert.doesNotMatch(result.gaps[0], /\b(?:41|30)\b/);
});

test("a claim about one part is not checked, however many figures it states", () => {
  for (const claim of [
    "The oil pan drain plug torque is 41 N*m",
    "The oil pan drain plug torque is 41 N*m (30 ft-lbf)",
    "Tighten the oil pan drain plug to 41 N*m, which is equivalent to 30 ft-lbf",
    "Replace the gasket",
    "",
  ]) {
    assert.deepEqual(
      checkClaimParts(claim, ONE_ROW),
      { grounded: true, checked: false, detail: "", part: "" },
      claim
    );
  }
});

test("words that only describe a value are not read as parts", () => {
  const text = "Battery voltage 11 to 14 V.";

  for (const claim of [
    "Battery voltage must be at least 11 V and no more than 14 V",
    "The battery voltage ranges from a low of 11 V to a high of 14 V",
  ]) {
    assert.equal(verify(claim, text).documentSupported.length, 1, claim);
  }
});
