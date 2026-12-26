import assert from "node:assert/strict";
import test from "node:test";

// The owner's rule for PR #210 (2026-12-26): a page printed for another engine
// stays that engine's until a clear label for the owner's, and anything less
// clear is refused or cautioned, never confirmed. Run through the whole Ask
// verifier, because the promise is about what reaches the owner. Every string
// is invented text (the repository is public).
import { verifyEvidence } from "../src/services/askEvidenceContract.js";
import { EMPTY_APPLICABILITY_PROFILE } from "../src/services/vehicleApplicabilityProfile.js";

const FIGURE = { quote: "Oil drain plug 40 N*m", claim: "The oil drain plug torque is 40 N*m." };
const STEP = { quote: "Install the cover plate securely", claim: "Install the cover plate securely." };

function judge(chunkText, { quote = FIGURE.quote, claim = FIGURE.claim, engineCode = "2ZR-FE", scopeAtStart, scopeVersion } = {}) {
  assert.ok(chunkText.toLowerCase().includes(quote.toLowerCase()), `fixture: quote not in ${chunkText}`);
  const result = verifyEvidence(
    { documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }], generalGuidance: [], gaps: [] },
    [{ documentId: 1, documentTitle: "Manual", originalFilename: "m.pdf", pageNumber: 1, chunkIndex: 0, chunkText, scopeAtStart, scopeVersion }],
    { applicabilityProfile: { ...EMPTY_APPLICABILITY_PROFILE, engineCode } }
  );
  const [accepted] = result.documentSupported;

  return accepted ? accepted.applicability.verdict : `refused:${result.rejected[0].reason}`;
}

const refused = (verdict, label) => assert.match(verdict, /^refused:(?:wrong_variant|variant_unresolved)$/, label);

// References to the owner's engine that say nothing about the text after them.
const REFERENCES = [
  "Use the same tool (2ZR-FE).",
  "Compare with 2ZR-FE.",
  "The 2ZR-FE uses a different gasket.",
  "This does not fit the 2ZR-FE.",
  "Not for 2ZR-FE:",
  "Not applicable to 2ZR-FE:",
  "Except 2ZR-FE:",
  "Does not apply to 2ZR-FE engine:",
  "As with 2ZR-FE engine:",
  "Shared with 2ZR-FE Models.",
  "Refer to the procedure for 2ZR-FE.",
  "2ZR-FE is not covered.",
  "Discard (2ZR-FE) shims.",
  "Use gauge (for 2ZR-FE).",
  "Never fit 2ZR-FE:",
  "Excluding 2ZR-FE:",
  "Models lacking 2ZR-FE:",
  "Prohibited: 2ZR-FE:",
  "Same as 2ZR-FE: use grease.",
  "NOTE: 2ZR-FE: different part.",
  "2ZR-FE engine: not applicable.",
  "2ZR-FE: N/A.",
  "Special tool 2ZR-FE 10 mm.",
  "Use a 10 mm 2ZR-FE Gauge.",
  "Lubricate (2ZR-FE) seals first.",
  "Torque (2ZR-FE) bolts in order.",
  "Before removing the lower cover (for 2ZR-FE) drain the coolant into a pan.",
];

const OTHER_ENGINE_CONTEXTS = {
  "row label": (body) => `Lubrication. 2AZ-FE engine: ${body}`,
  "article title": (body) => `Vehicle > Engine > Oil > Replacement (2AZ-FE) NOTICE: Use care. ${body}`,
  "diagram title": (body) => `<2AZ-FE> ${body}`,
  "inline block": (body) => `Oil service (for 2AZ-FE) Clean every mating surface with a lint free cloth. ${body}`,
};

for (const [context, wrap] of Object.entries(OTHER_ENGINE_CONTEXTS)) {
  test(`under a 2AZ-FE ${context}, no passing or negated 2ZR-FE reference lets the text through`, () => {
    for (const reference of REFERENCES) {
      for (const item of [FIGURE, STEP]) {
        const chunk = wrap(`${reference} ${item.quote}.`);
        refused(judge(chunk, item), chunk);
      }
    }
  });
}

test("with no other engine on the page, a passing reference never reads as confirmation", () => {
  for (const reference of REFERENCES) {
    for (const item of [FIGURE, STEP]) {
      const chunk = `Lubrication. ${reference} ${item.quote}.`;
      assert.notEqual(judge(chunk, item), "applies", chunk);
    }
  }
});

test("text the page rules out for the owner's engine is refused", () => {
  for (const label of ["Not for 2ZR-FE:", "Does not apply to 2ZR-FE:", "Except 2ZR-FE:", "Engines without 2ZR-FE:"]) {
    refused(judge(`Lubrication. ${label} ${FIGURE.quote}.`), label);
  }
});

test("another engine named straight after the figure is that figure's engine", () => {
  for (const tail of ["(for 2AZ-FE).", "(2AZ-FE).", "for 2AZ-FE engines.", "(30 ft.*lbf) (for 2AZ-FE).", "(for 2AZ-FE), then check for leaks.", "(except 2ZR-FE).", "(2AZ-FE only)."]) {
    refused(judge(`Lubrication. ${FIGURE.quote} ${tail}`), tail);
  }
});

test("another engine named straight after a printed range is that range's engine", () => {
  const quote = "Sensor voltage 0.6 to 1.2 V";
  refused(judge(`Checks. ${quote} (for 2AZ-FE).`, { quote, claim: "The sensor voltage is 0.6 to 1.2 V." }));
});

test("excluding another engine is not confirmation for the owner's", () => {
  assert.equal(judge(`Lubrication. Except 2AZ-FE: ${FIGURE.quote}.`), "not_stated");
  assert.equal(judge(`Lubrication. Not for 2AZ-FE: ${FIGURE.quote}.`), "refused:wrong_variant");
});

test("a claim's engine is compared with the SAVED engine, whichever that is", () => {
  const designation = "For the 1.8L (2ZR-FE), the oil drain plug torque is 40 N*m.";
  const chunk = `Lubrication. ${FIGURE.quote}.`;

  assert.equal(judge(chunk, { claim: designation }), "not_stated");
  refused(judge(chunk, { claim: designation, engineCode: "2AZ-FE" }));
  refused(judge(chunk, { claim: designation, engineCode: null }));
  refused(judge(`Lubrication. 2AZ-FE engine: ${FIGURE.quote}.`, { claim: "For the 2AZ-FE, the oil drain plug torque is 40 N*m." }));
  refused(judge(`Clean up. ${STEP.quote}.`, { quote: STEP.quote, claim: "For the 2AZ-FE, install the cover plate securely." }));
});

test("a label cut at the start of a chunk may have lost its 'Except', so it is not confirmation", () => {
  assert.equal(judge(`2ZR-FE: ${FIGURE.quote}.`), "not_stated");
});

test("a stored scope's row or block for the owner's engine is not confirmation; another engine's refuses", () => {
  const stored = (value, kind) => ({
    scopeAtStart: JSON.stringify({ engine: { value, exclude: false, kind }, plant: null }),
    scopeVersion: "scope-v2",
  });

  assert.equal(judge(`${FIGURE.quote}.`, stored("2ZR-FE", "row_label")), "not_stated");
  assert.equal(judge(`${FIGURE.quote}.`, stored("2ZR-FE", "article_title")), "applies");
  for (const kind of ["row_label", "inline_for", "article_title", "diagram_title"]) {
    refused(judge(`Use the same tool (2ZR-FE). ${FIGURE.quote}.`, stored("2AZ-FE", kind)), kind);
  }
});

test("the owner's own, clearly labelled text is still confirmed, beside another engine's or alone", () => {
  for (const chunk of [
    "Lubrication. 2ZR-FE engine: Oil drain plug 40 N*m. 2AZ-FE engine: Oil drain plug 45 N*m.",
    "Lubrication. 2AZ-FE engine: Oil drain plug 45 N*m. 2ZR-FE engine: Oil drain plug 40 N*m.",
    "Lubrication. 2AZ-FE Oil drain plug 45 N*m 2ZR-FE Oil drain plug 40 N*m.",
    "Lubrication. 1. INSTALL DRAIN PLUG (for 2AZ-FE) Use a new gasket. Oil drain plug 45 N*m. 2. INSTALL DRAIN PLUG (for 2ZR-FE) Use a new gasket. Oil drain plug 40 N*m.",
    "Vehicle > Engine > Oil > Replacement (2ZR-FE) NOTICE: Use a new gasket. Oil drain plug 40 N*m.",
    "<2AZ-FE> Oil drain plug 45 N*m. <2ZR-FE> Use a new gasket. Oil drain plug 40 N*m.",
  ]) {
    assert.equal(judge(chunk), "applies", chunk);
  }
});

test("text that names no engine is still accepted with the caution", () => {
  for (const chunk of [
    "Lubrication. Oil drain plug 40 N*m.",
    "Lubrication. Oil drain plug 40 N*m. 2AZ-FE engine: oil filter 25 N*m.",
    "Lubrication. 2AZ-FE [ LUBRICATION SYSTEM + ] Oil drain plug 40 N*m.",
    "2AZ-FE engine: oil filter 25 N*m. 2. INSTALL DRAIN PLUG Oil drain plug 40 N*m.",
  ]) {
    assert.equal(judge(chunk), "not_stated", chunk);
  }
});
