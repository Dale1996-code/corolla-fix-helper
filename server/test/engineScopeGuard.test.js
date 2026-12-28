import assert from "node:assert/strict";
import test from "node:test";

// The owner's rule for PR #210 (2026-12-26): a page printed for another engine
// stays that engine's until a clear label for the owner's, and anything less
// clear is refused or cautioned, never confirmed. Run through the whole Ask
// verifier, because the promise is about what reaches the owner. Every string
// is invented text (the repository is public).
import { verifyEvidence } from "../src/services/askEvidenceContract.js";
import { APPLICABILITY_SCOPE_VERSION, resolveSegments, scopeAt } from "../src/services/applicabilityScope.js";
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
    scopeVersion: "scope-v3",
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

// ---- Independent review of 2026-12-26 ----

const REVIEW_QUOTE_OTHER = [
  // B1: labels printed AFTER their figures, one row after another.
  "Tightening torque. Oil drain plug 37 N*m 2ZR-FE Oil drain plug 40 N*m 2AZ-FE Oil filter 25 N*m",
  "Tightening torque. Oil drain plug 37 N*m (27 ft.*lbf) 2ZR-FE Oil drain plug 40 N*m (30 ft.*lbf) 2AZ-FE Oil filter 25 N*m",
  "Tightening torque. Oil drain plug 37 N*m (for 2ZR-FE) Oil drain plug 40 N*m (for 2AZ-FE) Oil filter 25 N*m",
  // B2: the owner's title does not outrank a label on the figure itself.
  "<2ZR-FE> Use a new gasket. Oil drain plug 40 N*m (for 2AZ-FE) Check for leaks.",
  "Vehicle > Engine > Oil > Replacement (2ZR-FE) NOTICE: Use care. Torque: Oil drain plug 37 N*m (for 2ZR-FE) Oil drain plug 40 N*m (for 2AZ-FE) HINT: wipe.",
  "<2ZR-FE> Torque. Oil drain plug 40 N*m for 2AZ-FE vehicles.",
  "Torque. Oil drain plug 40 N*m (for 2AZ-FE) HINT: wipe.",
  "Torque. Oil drain plug 40 N*m {408 kgf*cm, 30 ft.*lbf} (for 2AZ-FE).",
  "Torque. Oil drain plug 40 N*m, 30 ft.*lbf (for 2AZ-FE).",
  "Torque. Oil drain plug 40 N*m (for 2AZ-FE with oil cooler).",
  // B3: a code in running text near a breadcrumb or in angle brackets is no title.
  "Vehicle > Engine > Lubrication > Specifications 2AZ-FE engine: Use the same tool (2ZR-FE). Oil drain plug 40 N*m.",
  "Vehicle > Engine > Oil INSTALL PLUG (for 2AZ-FE) Tool is shared (2ZR-FE). Oil drain plug 40 N*m.",
  "Torque. 2AZ-FE engine: Refer to the drawing <See 2ZR-FE> first. Oil drain plug 40 N*m.",
  // An unnumbered heading covers the numbered steps under it.
  "LUBRICATION SYSTEM (for 2AZ-FE) 1. REMOVE OIL PAN Drain the oil. 2. INSTALL OIL PAN Oil drain plug 40 N*m.",
  // The code without its "-FE".
  "Torque. 2ZR-FE: Oil drain plug 37 N*m 2AZ: Oil drain plug 40 N*m",
  "<2ZR-FE> Clean. <2AZ\u00adFE> Oil drain plug 40 N*m.",
];

test("review B1-B3: text the page prints for the 2AZ-FE is refused whatever owner label is nearby", () => {
  for (const chunk of REVIEW_QUOTE_OTHER) {
    refused(judge(chunk), chunk);
  }
  refused(judge(REVIEW_QUOTE_OTHER[0], { claim: "For the 2ZR-FE, the oil drain plug torque is 40 N*m." }));
  refused(
    judge("Tightening torque. Oil drain plug 40 N*m 2AZ-FE Oil drain plug 37 N*m 2ZR-FE Oil filter 25 N*m", {
      quote: "Oil drain plug 37 N*m",
      claim: "The oil drain plug torque is 37 N*m.",
      engineCode: "2AZ-FE",
    })
  );
  refused(
    judge("<2ZR-FE> Checks. Piston clearance 0.08 in. (for 2AZ-FE).", {
      quote: "Piston clearance 0.08 in.",
      claim: "The piston clearance is 0.08 in.",
    })
  );
  refused(
    judge(`${FIGURE.quote} (for 2AZ-FE) Next wipe.`, {
      scopeAtStart: JSON.stringify({ engine: { value: "2ZR-FE", exclude: false, kind: "article_title" }, plant: null }),
      scopeVersion: "scope-v3",
    })
  );
});

test("review B2: an instruction labelled at its end for the 2AZ-FE is refused, quoted with the label or without", () => {
  const chunk = "<2ZR-FE> Assembly. Apply seal packing to the bearing cap (for 2AZ-FE). Then wait.";
  const claim = "Apply seal packing to the bearing cap.";
  refused(judge(chunk, { quote: "Apply seal packing to the bearing cap", claim }));
  refused(judge(chunk, { quote: "Apply seal packing to the bearing cap (for 2AZ-FE)", claim }));
});

test("review B3: running text near a breadcrumb is not a title that confirms", () => {
  for (const chunk of [
    "Vehicle > Engine > Lubrication > Specifications Use the same tool (2ZR-FE). Oil drain plug 40 N*m.",
    "Torque. See drawing <See 2ZR-FE> first. Oil drain plug 40 N*m.",
  ]) {
    assert.notEqual(judge(chunk), "applies", chunk);
  }
});

test("a claim naming another engine by its short code is compared too", () => {
  refused(judge(`Clean up. ${STEP.quote}.`, { quote: STEP.quote, claim: "On the 2AZ engine, install the cover plate securely." }));
});

test("review: a 'For 2ZR-FE:' or bulleted row beside a 2AZ-FE one is the owner's", () => {
  for (const chunk of [
    "Torque. For 2AZ-FE: Oil drain plug 45 N*m. For 2ZR-FE: Oil drain plug 40 N*m.",
    "Torque. - 2AZ-FE: Oil drain plug 45 N*m - 2ZR-FE: Oil drain plug 40 N*m",
  ]) {
    assert.equal(judge(chunk), "applies", chunk);
  }
});

test("a label straight after a figure outranks the title, heading, or row the figure is under", () => {
  for (const chunk of [
    "<2ZR-FE> Oil drain plug 40 N*m (for 2AZ-FE) Oil filter 25 N*m",
    "<2ZR-FE> Oil drain plug 40 N*m (2AZ-FE) Oil filter 25 N*m",
    "<2ZR-FE> Oil drain plug 40 N*m 2AZ-FE Oil filter 25 N*m",
    "Vehicle > Engine > Oil > Installation (2ZR-FE) INSTALL OIL DRAIN PLUG Torque: Oil drain plug 40 N*m (for 2AZ-FE) Oil filter 25 N*m",
    "1. INSTALL OIL PAN (for 2ZR-FE) Torque: Oil drain plug 37 N*m (for 2ZR-FE) Oil drain plug 40 N*m (for 2AZ-FE) Oil filter 25 N*m",
    "Torque. 2ZR-FE: Oil drain plug 37 N*m Oil drain plug 40 N*m (for 2AZ-FE) Oil filter 25 N*m",
    "<2ZR-FE> Torque. Oil drain plug 40 N*m 408 kgf*cm 30 ft.*lbf (for 2AZ-FE).",
    "<2ZR-FE> Torque. Oil drain plug 40 N*m; 30 ft.*lbf (for 2AZ-FE).",
    "<2ZR-FE> Torque. Oil drain plug 40 N*m *1 *1: for 2AZ-FE.",
    "2ZR-FE: Oil drain plug 37 N*m Others: Oil drain plug 40 N*m",
    "Vehicle > Engine > Oil 2AZ-FE engine: Use the same tool (2ZR-FE) NOTICE: Take care. Oil drain plug 40 N*m.",
    "Torque. 2AZ-FE engine: See drawing <2ZR-FE> first. Oil drain plug 40 N*m.",
  ]) {
    refused(judge(chunk), chunk);
  }

  const capacity = { quote: "Engine oil capacity 4.4 liters", claim: "The engine oil capacity is 4.4 liters." };
  for (const head of ["Capacity.", "<2ZR-FE>"]) {
    refused(judge(`${head} Engine oil capacity 4.4 liters (4.7 US qts, 3.9 Imp. qts) (for 2AZ-FE).`, capacity), head);
  }
  refused(
    judge("<2ZR-FE> Checks. Ring gap 0.2 mm to 0.3 mm (for 2AZ-FE).", { quote: "Ring gap 0.2 mm to 0.3 mm", claim: "The ring gap is 0.2 mm to 0.3 mm." })
  );
});

test("a label straight after an instruction names its engine, whatever follows the label", () => {
  for (const chunk of [
    `(a) ${STEP.quote} (for 2AZ-FE) (b) Wipe.`,
    `<2ZR-FE> (a) ${STEP.quote} (for 2AZ-FE) (b) Wipe.`,
    `<2ZR-FE> Assembly. ${STEP.quote} (for 2AZ-FE) HINT: Wipe.`,
    `<2ZR-FE> 1. ${STEP.quote} (for 2AZ-FE) 2. REMOVE CAP`,
  ]) {
    refused(judge(chunk, STEP), chunk);
  }
});

test("a qualifier between a figure and its label does not hide the label", () => {
  const timing = { quote: "Ignition timing 8 to 12 degrees", claim: "The ignition timing is 8 to 12 degrees." };
  const idle = { quote: "Idle speed 650 rpm", claim: "The idle speed is 650 rpm." };
  const coolant = { quote: "Coolant capacity 6.3 liters", claim: "The coolant capacity is 6.3 liters." };

  for (const [chunk, item] of [
    ["Checks. Ignition timing 8 to 12 degrees BTDC (for 2AZ-FE).", timing],
    ["Vehicle > Engine > Ignition > Inspection (2ZR-FE) 1. INSPECT IGNITION TIMING Ignition timing 8 to 12 degrees BTDC (for 2AZ-FE).", timing],
    ["(a) Connect the tester (for 2ZR-FE) (b) Ignition timing 8 to 12 degrees BTDC (for 2AZ-FE).", timing],
    ["<2ZR-FE> Checks. Idle speed 650 rpm (A/T in N) (for 2AZ-FE) Next part", idle],
    ["<2ZR-FE> Checks. Idle speed 650 rpm (Shift lever in Neutral) (for 2AZ-FE) Next part", idle],
    ["(a) Connect the tester (for 2ZR-FE) (b) Coolant capacity 6.3 liters (M/T) (for 2AZ-FE) Next part", coolant],
    ["Coolant capacity 20 liters (5.9 U.S. Qts.) (for 2ZR-FE) Coolant capacity 6.3 liters (5.9 U.S. Qts.) (for 2AZ-FE)", coolant],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (30 FT. LBS.) (SST: 09155. Socket) (for 2AZ-FE) Next part", FIGURE],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (For 2AZ-FE) Next part", FIGURE],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (FOR 2AZ-FE) Next part", FIGURE],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (Except 2ZR-FE) Next part", FIGURE],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (Models with 2AZ-FE) Next part", FIGURE],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (for 2.4L 2AZ-FE) Next part", FIGURE],
    ["<2ZR-FE> Torque. Oil drain plug 40 N*m (Engine: 2AZ-FE) Next part", FIGURE],
  ]) {
    refused(judge(chunk, item), chunk);
  }
});

// The rule since the fourth review: no wording between the two is listed. Another
// engine named after a figure or instruction, in its step and by the end of the
// next sentence, refuses it unless the name clearly opens the next row or title.
test("another engine named after a figure or instruction refuses it, whatever stands between", () => {
  const between = ["", " Maximum", " Standard", " Cold Engine", " when Hot", " with Seal Packing", " Bolt A", " (New bolt)", ".", " |", " *1", " <", " ["];
  const labels = ["(for 2AZ-FE)", "For 2AZ-FE", "Only for 2AZ-FE", "Models with 2AZ-FE", "Vehicles with 2AZ-FE", "Except 2ZR-FE", "Engine: 2AZ-FE", "2AZ-FE", "2AZ-FE Only", "[2AZ-FE]", "This applies only to 2AZ-FE"];
  const heads = ["Torque.", "<2ZR-FE> Torque.", "Vehicle > Engine > Oil > Installation (2ZR-FE) 1. INSTALL OIL PAN (a)", "1. INSTALL OIL PAN (for 2ZR-FE)"];

  for (const head of heads) {
    for (const item of [FIGURE, STEP]) {
      for (const middle of between) {
        for (const label of labels) {
          for (const end of [".", " (b) Wipe.", ""]) {
            const chunk = `${head} ${item.quote}${middle} ${label}${end}`;
            refused(judge(chunk, item), chunk);
          }
        }
      }
    }
  }
  for (const tail of ["(for 2AZ-FE): (1) Wipe.", "<2AZ-FE> (d) Wipe.", "as on the 2AZ-FE.", "*1 Oil filter 25 N*m. Wipe. Wait. *1: Only for 2AZ-FE"]) {
    refused(judge(`<2ZR-FE> Torque. ${FIGURE.quote} ${tail}`), tail);
  }
});

test("another engine's name that clearly opens the next step, row, or title does not refuse the text before it", () => {
  const title = "Vehicle > Engine > Oil > Installation (2ZR-FE) 1. INSTALL OIL PAN";
  for (const chunk of [
    `${title} ${FIGURE.quote} 2. INSTALL OIL FILTER (for 2AZ-FE) Use a new one.`,
    `${title} (a) ${FIGURE.quote} (b) for 2AZ-FE: Wipe.`,
    `${title} (a) ${FIGURE.quote} (b) Wipe the pan (for 2AZ-FE).`,
    `${title} ${FIGURE.quote} 2AZ-FE: Oil filter 25 N*m`,
    `${title} ${FIGURE.quote}. 2AZ-FE Oil filter 25 N*m`,
    `Torque. 2ZR-FE ${FIGURE.quote} 2AZ-FE Oil drain plug 45 N*m`,
    `<2ZR-FE> ${FIGURE.quote} <2AZ-FE> NOTICE: Use care.`,
    `${title} ${FIGURE.quote}. Use a new gasket. Wipe the pan (for 2AZ-FE).`,
  ]) {
    assert.equal(judge(chunk), "applies", chunk);
  }
  assert.equal(judge(`Torque. (for 2ZR-FE) 40 N*m (for 2AZ-FE) 45 N*m`, { quote: "Torque. (for 2ZR-FE) 40 N*m", claim: "The torque is 40 N*m." }), "applies");
});

test("a heading that opens with another engine covers the steps under it", () => {
  refused(judge("<2ZR-FE> 2AZ-FE ENGINE 1. CLEAN PAN Wipe. 2. INSTALL PLUG Oil drain plug 40 N*m."));
  refused(judge("2AZ-FE IGNITION SYSTEM 1. REMOVE COIL Pull. 2. INSTALL PLUG Oil drain plug 40 N*m."));
});

test("an unnumbered heading covers its steps with or without 'for'", () => {
  refused(judge("IGNITION SYSTEM (2AZ-FE) 1. REMOVE COIL Lift it out. 2. INSTALL PLUG Oil drain plug 40 N*m."));
});

test("fifth review: a footnote, a label sentence, and a one-word heading name the 2AZ-FE's text too", () => {
  for (const head of ["Torque.", "<2ZR-FE>", "Vehicle > Engine > Oil > Installation (2ZR-FE) 1. INSTALL OIL PAN"]) {
    for (const item of [FIGURE, STEP]) {
      for (const tail of [
        "* * for vehicles with 2AZ-FE.", " * for models with 2AZ-FE", "* * only for 2AZ-FE.", " *a Oil filter 25 N*m. Wipe. Wait. *a: for 2AZ-FE",
        ". For 2AZ-FE Models.", ". For 2AZ-FE Engine", ". 2AZ-FE Engine only.", ". 2AZ-FE Vehicles.",
        " (same as 2ZR-FE) (for 2AZ-FE)", " with the 2ZR-FE tool (for 2AZ-FE).", " [See 2ZR-FE] (for 2AZ-FE).",
      ]) {
        const chunk = `${head} ${item.quote}${tail}`;
        refused(judge(chunk, item), chunk);
      }
    }
  }
  for (const heading of ["INSTALLATION (for 2AZ-FE)", "REMOVAL (2AZ-FE)", "Installation (for 2AZ-FE)", "Oil Pan (for 2AZ-FE Engine)", "OIL PAN - 2AZ-FE", "For 2AZ-FE:", "2AZ-FE"]) {
    for (const head of ["", "<2ZR-FE> "]) {
      const chunk = `${head}${heading} 1. REMOVE OIL PAN Drain it. 2. INSTALL DRAIN PLUG Oil drain plug 40 N*m.`;
      refused(judge(chunk), chunk);
    }
  }
});

test("fifth review: the owner's text before a new title, or under its own one-word heading, is kept", () => {
  assert.equal(judge(`<2ZR-FE> ${FIGURE.quote}. <2AZ-FE> Oil filter 25 N*m`), "applies");
  assert.equal(judge(`REMOVAL (for 2AZ-FE) 1. REMOVE OIL PAN Drain it. INSTALLATION (for 2ZR-FE) 1. INSTALL DRAIN PLUG ${FIGURE.quote}.`), "not_stated");
});

// ---- Library comparison of 2026-12-26 (layouts reworded) ----

test("library check: a cross-reference or a numbered 2AZ-FE step does not head the steps after it", () => {
  for (const chunk of [
    `Service. (a) Remove the shaft. [FRONT SHAFT ASSEMBLY (for 2AZ-FE) + ] 4. INSTALL OIL PAN ${FIGURE.quote}.`,
    `BRACKET ASSEMBLY (for 2AZ-FE) (a) Remove the bolt. 8. INSTALL OIL PAN ${FIGURE.quote}.`,
    `7. REMOVE NO. 4 ENGINE BRACKET (for 2AZ-FE) (a) Remove the bolt. 8. INSTALL OIL PAN ${FIGURE.quote}.`,
    `12. REMOVE FRONT DRIVE SHAFT ASSEMBLY AND TRANSVERSE ENGINE MOUNTING INSULATOR (for 2AZ-FE) Pull. 13. INSTALL OIL PAN ${FIGURE.quote}.`,
  ]) {
    assert.equal(judge(chunk), "not_stated", chunk);
  }
  refused(judge(`Service. BRACKET ASSEMBLY (for 2AZ-FE) (a) ${FIGURE.quote}. 8. INSTALL OIL PAN Wipe.`));
  refused(judge(`<2ZR-FE> ${FIGURE.quote} [OIL PAN (for 2AZ-FE) + ]`));
});

test("library check: a 'not' about something else does not rule out a bracketed owner's code", () => {
  assert.notEqual(judge(`Lamp does not come on [2ZR-FE CHART] ${FIGURE.quote}.`), "refused:wrong_variant");
  refused(judge(`Torque. Not for 2ZR-FE: ${FIGURE.quote}.`));
});

test("library check: the article titles these manuals print confirm the owner's text, another engine's never", () => {
  const titles = (engine) => [
    `Vehicle > Engine > Oil > Testing 2A ${engine} ENGINE CONTROL: OIL PRESSURE: INSPECTION`,
    `Vehicle > Engine > Oil > Testing OIL PAN (for ${engine}): INSPECTION`,
  ];
  for (const title of titles("2ZR-FE")) {
    assert.equal(judge(`${title} ${FIGURE.quote}.`), "applies", title);
  }
  for (const passing of ["2AZ-FE engine: Use the tool for the 2ZR-FE ENGINE CONTROL: OIL PRESSURE:", "Wipe it. See (for 2ZR-FE): INSPECTION"]) {
    assert.notEqual(judge(`Vehicle > Engine > Oil > Testing ${passing} Wipe. ${FIGURE.quote}.`), "applies", passing);
  }
  for (const title of titles("2AZ-FE")) {
    assert.match(judge(`${title} ${FIGURE.quote}.`), /^refused:/, title);
  }
});

test("final review: a footnote or a stray bracket does not end a 2AZ-FE heading early", () => {
  const title = "Vehicle > Engine > Oil > Installation (2ZR-FE) 1. INSTALL OIL PAN";
  const heading = "LUBRICATION SYSTEM (for 2AZ-FE) Oil capacity 4.0 L* * for vehicles with cooler add more.";
  refused(judge(`${title} Wipe it. ${heading} ${FIGURE.quote}. 5. INSTALL PAN`));
  refused(judge(`${title} Torque [N*m. INSTALLATION (for 2AZ-FE) 1. CLEAN PAN Wipe. 2. INSTALL PLUG ${FIGURE.quote}.`));
  assert.equal(judge(`Service. ${heading} 5. INSTALL PAN ${FIGURE.quote}.`), "not_stated");
});

test("scope-v3: a merged-manual title confirms the owner's later steps, on its page and from a stored scope", () => {
  const title = (code) =>
    `Vehicle > Engine > Oil Pan > Service and Repair ${code} LUBRICATION: OIL PAN: REMOVAL; 2009 MY Corolla [12/2007 - ] 1. DRAIN OIL Wipe it. 2. INSTALL PLUG ${FIGURE.quote}.`;
  assert.equal(judge(title("2ZR-FE")), "applies");
  assert.match(judge(title("2AZ-FE")), /^refused:/);

  const later = `Wipe it. 2. INSTALL PLUG ${FIGURE.quote}.`;
  const stored = (code) => {
    const page = title(code);
    const { segments } = resolveSegments(page);
    return { scopeAtStart: JSON.stringify(scopeAt(segments, page.indexOf("Wipe it"))), scopeVersion: APPLICABILITY_SCOPE_VERSION };
  };
  assert.equal(judge(later, stored("2ZR-FE")), "applies");
  assert.match(judge(later, stored("2AZ-FE")), /^refused:/);
});
