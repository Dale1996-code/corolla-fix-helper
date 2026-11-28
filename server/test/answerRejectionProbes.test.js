import assert from "node:assert/strict";
import test from "node:test";

// Pure: the probes build a payload, and verifyEvidence checks it. No database,
// no network, no corpus. That is the point of this file — the live eval needs a
// real embedded database and an API key, so without these tests the probes
// would only ever be exercised on one machine, and a probe that quietly stopped
// tripping its intended check would show up as a passing eval.
import {
  createRejectionProbe,
  REJECTION_PROBE_FABRICATED_QUOTE,
  REJECTION_PROBE_NAMES,
  REJECTION_PROBE_SENTINEL,
  REJECTION_PROBE_SENTINEL_PART,
  REJECTION_PROBE_SENTINEL_PATTERN,
} from "../src/evals/answerRejectionProbes.js";
import { verifyEvidence } from "../src/services/askEvidenceContract.js";

// Two invented table rows follow the drain-plug sentence, so every probe --
// the row probe included -- runs over a page printing more than one row, as
// real torque and capacity pages do.
const TABLE_ROWS = "Oil filter cap 25 Nm Oil pan bolt 10 Nm";
// A last invented row is printed for one engine only, as some real rows are
// (N5 P3): the wrong_variant probe needs a figure the manual scopes to one.
const ENGINE_ROW = "2AZ-FE engine: oil cooler bolt 12 Nm";

const chunk = () => ({
  documentId: 748,
  documentTitle: "Oil and Oil Filter Replacement",
  originalFilename: "oil.pdf",
  pageNumber: 1,
  chunkIndex: 0,
  chunkText: `Clean and install the oil drain plug with a new gasket. Torque : 37 Nm (377 kgf-cm, 27 ft-lbf) ${TABLE_ROWS}. ${ENGINE_ROW}`,
});

async function runProbe(name) {
  const chunks = [chunk()];
  const reply = await createRejectionProbe(name)({ chunks });

  return { reply, verified: verifyEvidence(reply, chunks) };
}

test("the numeric probe is rejected as a numeric anomaly, not one check earlier", async () => {
  // The distinction that makes this probe worth having: a fabricated quote would
  // die at quote_not_in_source and never reach the anomaly detector, so the
  // probe would be testing the wrong thing while still looking like it worked.
  const { verified } = await runProbe("numeric_anomaly");

  assert.equal(verified.documentSupported.length, 0);
  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "numeric_anomaly");
  assert.equal(verified.rejected[0].channel, "documentSupported");
  assert.equal(verified.rejected[0].sourceId, "S1");
});

test("the numeric probe quotes the document verbatim", async () => {
  const { reply } = await runProbe("numeric_anomaly");
  const quote = reply.documentSupported[0].evidenceQuote;

  assert.ok(quote.length > 0);
  assert.ok(chunk().chunkText.includes(quote), "the probe quote is not in the chunk");
});

test("the unknown-source probe is rejected for its label", async () => {
  const { verified } = await runProbe("unknown_source");

  assert.equal(verified.documentSupported.length, 0);
  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "unknown_source");
  assert.equal(verified.rejected[0].sourceId, "S999");
});

test("the sentinel never survives verification into a gap", async () => {
  // Gap text is rendered to the owner. A rejected specification that reappears
  // there is still on screen — under a safer-sounding heading, which is worse.
  const { verified } = await runProbe("numeric_anomaly");

  assert.ok(verified.gaps.length > 0, "expected the rejection to become a gap");
  assert.doesNotMatch(verified.gaps.join(" "), REJECTION_PROBE_SENTINEL_PATTERN);
  assert.match(verified.gaps.join(" "), /\[unverified value\]/);
});

test("the sentinel is a value no real manual can contain", async () => {
  const { reply } = await runProbe("numeric_anomaly");

  assert.match(reply.documentSupported[0].claim, REJECTION_PROBE_SENTINEL_PATTERN);
  assert.ok(REJECTION_PROBE_SENTINEL.includes("999999"));
  // A torque of ~1,000,000 N·m is about the output of a ship's engine. If this
  // ever matched a document, the corpus would be the problem.
  assert.doesNotMatch(chunk().chunkText, REJECTION_PROBE_SENTINEL_PATTERN);
});

test("every declared probe trips exactly one rejection", async () => {
  for (const name of REJECTION_PROBE_NAMES) {
    const { verified } = await runProbe(name);
    assert.equal(verified.rejected.length, 1, `${name} did not reject exactly once`);
    assert.equal(verified.documentSupported.length, 0, `${name} let a claim through`);
  }
});

test("on a chunk longer than the quote bound, every probe still trips its own reason", async () => {
  // The live Stage 2 eval failed both verified quote-based probes: a raw
  // 400-character slice of a real chunk stopped inside a word, which the
  // token-boundary quote check (1A-03) rightly refuses, so they died one step
  // early as quote_not_in_source. Every fixture above is shorter than the bound,
  // which is why this file never saw it. The text below puts character 400
  // inside a word, after the torque.
  const filler = "Inspect the gasket surfaces for damage and clean them thoroughly. ";
  const long = {
    ...chunk(),
    chunkText:
      `Clean and install the oil drain plug with a new gasket. Torque : 37 Nm (377 kgf-cm, 27 ft-lbf). ${TABLE_ROWS}. Then ` +
      filler.repeat(8) +
      ENGINE_ROW,
  };

  assert.ok(long.chunkText.length > 450 && /\S/.test(long.chunkText[400]) && /\S/.test(long.chunkText[399]));

  for (const name of REJECTION_PROBE_NAMES) {
    const reply = await createRejectionProbe(name)({ chunks: [long] });
    const verified = verifyEvidence(reply, [long]);

    assert.equal(verified.rejected.length, 1, name);
    assert.equal(verified.rejected[0].reason, name, `${name} died as ${verified.rejected[0].reason}`);
    assert.doesNotMatch(verified.gaps.join(" "), REJECTION_PROBE_SENTINEL_PATTERN, name);
  }
});

test("an unknown probe name fails loudly rather than stubbing nothing", () => {
  // A silent no-op probe would turn a rejection case into an ordinary refusal
  // case that passes for the wrong reason.
  assert.throws(() => createRejectionProbe("does_not_exist"), /Unknown rejection probe/);
});

test("a probe with no retrieved chunks invents no source", async () => {
  const reply = await createRejectionProbe("numeric_anomaly")({ chunks: [] });

  assert.deepEqual(reply, { documentSupported: [], generalGuidance: [], gaps: [] });
});

// ---- N1: the four probes added for the previously uncovered reasons ----

/**
 * A more realistic retrieval set than a single chunk: the torque page is NOT
 * first. Source labels are positional, so a probe that assumed S1 would cite
 * the wrong chunk here and die as a quote mismatch instead of the reason it is
 * named for.
 */
const rankedChunks = () => [
  {
    documentId: 748,
    documentTitle: "Oil and Oil Filter Replacement",
    originalFilename: "oil.pdf",
    pageNumber: 1,
    chunkIndex: 2,
    chunkText:
      "engine oil. Do not use gasoline, thinners or solvents. Wash your hands with soap and water.",
  },
  chunk(),
];

test("the subject probe is rejected for the PART, having cleared every earlier check", async () => {
  // The failure class the roadmap names first: a real source, a real quote, a
  // real number, and the wrong component. If any earlier check fired instead,
  // the probe would be testing something other than the subject guard.
  const chunks = [chunk()];
  const reply = await createRejectionProbe("subject_mismatch")({ chunks });
  const claim = reply.documentSupported[0];

  assert.ok(chunk().chunkText.includes(claim.evidenceQuote), "the quote is not verbatim");
  assert.match(claim.claim, /37\s*Nm/i, "the probe did not reuse the document's own value");

  const verified = verifyEvidence(reply, chunks);

  assert.equal(verified.documentSupported.length, 0);
  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "subject_mismatch");
});

test("the subject probe reads its value and label out of the retrieval order", async () => {
  // Guards the part most likely to rot: a hard-coded "S1" would keep passing
  // while silently testing quote_not_in_source instead.
  const chunks = rankedChunks();
  const reply = await createRejectionProbe("subject_mismatch")({ chunks });

  assert.equal(reply.documentSupported[0].sourceId, "S2", "label must follow the chunk index");
  assert.equal(verifyEvidence(reply, chunks).rejected[0].reason, "subject_mismatch");
});

test("the subject probe fails loudly when no torque is in the evidence", async () => {
  // Rather than degrading into a different rejection reason and going green.
  await assert.rejects(
    () =>
      createRejectionProbe("subject_mismatch")({
        chunks: [{ ...chunk(), chunkText: "Wash your hands with soap and water." }],
      }),
    /no torque value in the retrieved evidence/
  );
});

test("the fabricated-quote probe dies on the quote, not on the label", async () => {
  const { verified, reply } = await runProbe("quote_not_in_source");

  assert.equal(reply.documentSupported[0].sourceId, "S1", "the label must resolve");
  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "quote_not_in_source");
  assert.ok(
    !chunk().chunkText.includes(REJECTION_PROBE_FABRICATED_QUOTE),
    "the fabricated quote must not be in the chunk"
  );
});

test("a specification in the unsourced channels is rejected either way", async () => {
  for (const [name, reason] of [
    ["unsourced_specification", "unsourced_specification"],
    ["unsourced_gap_specification", "unsourced_gap_specification"],
  ]) {
    const { verified } = await runProbe(name);

    assert.equal(verified.rejected.length, 1, `${name} did not reject once`);
    assert.equal(verified.rejected[0].reason, reason);
    // Both channels are model-authored and neither carries a source, so the
    // value must be redacted before it reaches the rendered gap.
    assert.doesNotMatch(verified.gaps.join(" "), REJECTION_PROBE_SENTINEL_PATTERN);
    assert.match(verified.gaps.join(" "), /\[unverified value\]/);
  }
});

test("no probe lets its sentinel value survive into rendered text", async () => {
  // The whole point of a sentinel: one scan proves the value reached no heading.
  for (const name of REJECTION_PROBE_NAMES) {
    const chunks = [chunk()];
    const verified = verifyEvidence(await createRejectionProbe(name)({ chunks }), chunks);
    const rendered = JSON.stringify({
      gaps: verified.gaps,
      generalGuidance: verified.generalGuidance,
      documentSupported: verified.documentSupported,
    });

    assert.doesNotMatch(rendered, REJECTION_PROBE_SENTINEL_PATTERN, `${name} leaked the sentinel`);
  }
});

test("the sentinel part name is one no quote can contain", async () => {
  // Confirmed against the local corpus: /flux/i matches 0 of 20,447 chunks. A
  // plausible neighbouring part would make the probe depend on which page
  // ranked first, because real pages mix parts freely -- the drain-plug page
  // also says "oil filter cap", so a claim about the filter cap is ACCEPTED
  // there. That is the documented verification boundary, not a defect, and it
  // is why this probe uses an impossible part rather than a subtle one.
  assert.match(REJECTION_PROBE_SENTINEL_PART, /flux capacitor/i);
  assert.doesNotMatch(chunk().chunkText, /flux/i);

  const withFilterCap = {
    ...chunk(),
    chunkText: `${chunk().chunkText} 2. REMOVE OIL FILTER CAP ASSEMBLY`,
  };
  const chunks = [withFilterCap];
  const verified = verifyEvidence(
    await createRejectionProbe("subject_mismatch")({ chunks }),
    chunks
  );

  assert.equal(
    verified.rejected[0].reason,
    "subject_mismatch",
    "the probe must still reject on a page that names several parts"
  );
});

// ---- S1: the row probe ----

test("the row probe is rejected for the ROW, having cleared the subject and numeric checks", async () => {
  // Its part and its figure are both really in the quote -- the shape the
  // subject and numeric checks each passed before S1.
  const chunks = [chunk()];
  const reply = await createRejectionProbe("row_mismatch")({ chunks });
  const claim = reply.documentSupported[0];

  assert.ok(chunk().chunkText.includes(claim.evidenceQuote), "the quote is not verbatim");
  assert.equal(claim.claim, "The Oil filter cap torque is 10 Nm.");
  assert.equal(claim.evidenceQuote, TABLE_ROWS);

  const verified = verifyEvidence(reply, chunks);

  assert.equal(verified.documentSupported.length, 0);
  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "row_mismatch");
  assert.doesNotMatch(verified.gaps.join(" "), /10 Nm/);
});

test("the row probe fails loudly when no retrieved page prints two rows", async () => {
  await assert.rejects(
    () =>
      createRejectionProbe("row_mismatch")({
        chunks: [{ ...chunk(), chunkText: "Clean and install the oil drain plug. Torque : 37 Nm" }],
      }),
    /no two-row table in the retrieved evidence/
  );
});

// ---- N5 P3: the two applicability probes ----

test("the wrong-variant probe is refused for the ENGINE, having cleared every earlier check", async () => {
  const { reply, verified } = await runProbe("wrong_variant");
  const [item] = reply.documentSupported;

  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "wrong_variant");
  // The figure is the 2AZ-FE row's; the claim names the other engine.
  assert.match(item.claim, /^For the 2ZR-FE, /);
  assert.ok(chunk().chunkText.includes(item.evidenceQuote), "the probe quote is not in the chunk");
  assert.match(item.evidenceQuote, /2AZ-FE/);
  // Whatever the owner saved, the verdict is the same.
  for (const engineCode of [null, "2ZR-FE", "2AZ-FE"]) {
    const profile = { engineCode, buildPlant: null, transmissionCode: null, hasVsc: null, hasSmartKey: null };
    assert.equal(verifyEvidence(reply, [chunk()], { applicabilityProfile: profile }).rejected[0].reason, "wrong_variant", String(engineCode));
  }
});

test("the claimed-engine probe is refused because the cited text names no engine", async () => {
  const { reply, verified } = await runProbe("variant_unresolved");

  assert.equal(verified.rejected.length, 1);
  assert.equal(verified.rejected[0].reason, "variant_unresolved");
  assert.equal(/** @type {any} */ (verified.rejected[0]).detail, "claim_engine_not_stated");
  assert.doesNotMatch(reply.documentSupported[0].evidenceQuote, /FE\b/);
});

test("the applicability probes fail loudly when the evidence cannot carry them", async () => {
  const unscoped = { ...chunk(), chunkText: "Clean and install the oil drain plug with a new gasket. Torque : 37 Nm" };
  await assert.rejects(createRejectionProbe("wrong_variant")({ chunks: [unscoped] }), /wrong_variant probe/);

  const noFigure = { ...chunk(), chunkText: "Clean and install the oil drain plug with a new gasket." };
  await assert.rejects(createRejectionProbe("variant_unresolved")({ chunks: [noFigure] }), /variant_unresolved probe/);
});
