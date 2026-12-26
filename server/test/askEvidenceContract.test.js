import assert from "node:assert/strict";
import test from "node:test";

// Pure contract logic: no database, no network. Safe to import directly.
import {
  ASK_REJECTION_CHANNELS,
  ASK_REJECTION_REASONS,
  checkClaimNumbers,
  checkClaimSubject,
  checkUnrecognizedFigures,
  deriveEvidenceStatus,
  extractSpecNumbers,
  quoteAppearsInChunk,
  redactSpecNumbers,
  renderEvidenceAnswer,
  validateEvidencePayload,
  verifyEvidence,
} from "../src/services/askEvidenceContract.js";
import { ENTRY_SCOPE_VERSION } from "../src/services/evidenceApplicability.js";
import { EMPTY_APPLICABILITY_PROFILE } from "../src/services/vehicleApplicabilityProfile.js";

const chunk = (overrides = {}) => ({
  documentId: 7,
  documentTitle: "Oil and Oil Filter Replacement",
  originalFilename: "oil.pdf",
  pageNumber: 1,
  chunkIndex: 0,
  chunkText:
    "Clean and install the oil drain plug with a new gasket. Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
  ...overrides,
});

const payload = (overrides = {}) => ({
  documentSupported: [],
  generalGuidance: [],
  gaps: [],
  ...overrides,
});

// ---- Validator ----

test("the validator accepts a well-formed payload", () => {
  const result = validateEvidencePayload(
    payload({
      documentSupported: [{ claim: "Torque is 37 Nm.", sourceId: "S1", evidenceQuote: "37 Nm" }],
      generalGuidance: ["Let the engine cool first."],
      gaps: ["No filter part number."],
    })
  );

  assert.equal(result.ok, true);
  assert.equal(result.value.documentSupported.length, 1);
});

test("the validator rejects malformed payloads instead of coercing them", () => {
  const cases = [
    [null, "not_an_object"],
    ["text", "not_an_object"],
    [[], "not_an_object"],
    [{}, "documentSupported_not_an_array"],
    [payload({ documentSupported: ["nope"] }), "claim_not_an_object"],
    [payload({ documentSupported: [{ claim: "x", sourceId: "S1" }] }), "claim_missing_fields"],
    [{ documentSupported: [], gaps: [] }, "generalGuidance_not_an_array"],
    [{ documentSupported: [], generalGuidance: [] }, "gaps_not_an_array"],
    [payload({ unexpected: "field" }), "unexpected_payload_field"],
    [
      payload({
        documentSupported: [
          { claim: "x", sourceId: "S1", evidenceQuote: "q", chunkId: 999 },
        ],
      }),
      "claim_unexpected_field",
    ],
    [
      payload({ documentSupported: [{ claim: "", sourceId: "S1", evidenceQuote: "q" }] }),
      "claim_missing_fields",
    ],
  ];

  for (const [input, reason] of cases) {
    const result = validateEvidencePayload(/** @type {any} */ (input));
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(input)}`);
    assert.equal(result.reason, reason);
  }
});

test("the validator rejects non-string guidance and gap entries", () => {
  assert.deepEqual(
    validateEvidencePayload(payload({ generalGuidance: ["ok", 42], gaps: [] })),
    { ok: false, reason: "generalGuidance_item_not_a_string" }
  );
  assert.deepEqual(
    validateEvidencePayload(payload({ generalGuidance: [], gaps: [{}, "real gap"] })),
    { ok: false, reason: "gaps_item_not_a_string" }
  );
});

// ---- Quote verification ----

test("a verbatim quote is accepted despite whitespace and case differences", () => {
  assert.equal(quoteAppearsInChunk("torque :  37   nm", chunk().chunkText), true);
});

test("a paraphrased quote is rejected", () => {
  assert.equal(quoteAppearsInChunk("The torque value is 37 newton meters", chunk().chunkText), false);
});

test("an empty quote is rejected", () => {
  assert.equal(quoteAppearsInChunk("", chunk().chunkText), false);
  assert.equal(quoteAppearsInChunk("37 Nm", ""), false);
});

test("a quote must start and end on a token boundary, never inside a number or word (1A-03)", () => {
  const lugNut = "Wheel lug nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf).";

  for (const [quote, text] of [
    ["Wheel lug nut torque 10", lugNut],
    ["5 N*m to the oil filter cap", "Apply 25 N*m to the oil filter cap."],
    ["5 mm", "Minimum thickness 1.5 mm"],
    ["thickness 1.", "Minimum thickness 1.5 mm"],
    ["500 kPa", "Compression 1,500 kPa"],
    ["orque : 37 Nm", chunk().chunkText],
    ["e", "Inspect the gasket."],
  ]) {
    assert.equal(quoteAppearsInChunk(quote, text), false, quote);
  }

  for (const [quote, text] of [
    ["Wheel lug nut torque 103 N*m", lugNut],
    ["76 ft.*lbf).", lugNut],
    ["Torque : 37 Nm", chunk().chunkText],
    // Only the same kind of character is a cut: a number glued to a word is not.
    ["37 Nm", "Torque37 Nm"],
    // A cut occurrence earlier in the text does not hide a whole one later.
    ["torque 10 N*m", "Bolt A torque 103 N*m. Bolt B torque 10 N*m."],
  ]) {
    assert.equal(quoteAppearsInChunk(quote, text), true, quote);
  }
});

// ---- Numeric anomaly detector: scope ----

test("unit-bearing specifications are detected", () => {
  const specs = extractSpecNumbers(
    "Torque to 37 Nm or 27 ft-lbf, gap 0.8 mm, 4.2 liters, 13.5 volts, 200 kPa, 5W-30 oil"
  );
  const raws = specs.map((spec) => spec.raw.toLowerCase());

  assert.ok(raws.some((raw) => raw.includes("37")));
  assert.ok(raws.some((raw) => raw.includes("27")));
  assert.ok(raws.some((raw) => raw.includes("0.8")));
  assert.ok(raws.some((raw) => raw.includes("4.2")));
  assert.ok(raws.some((raw) => raw.includes("13.5")));
  assert.ok(raws.some((raw) => raw.includes("200")));
  assert.ok(raws.some((raw) => raw.includes("5w")));
});

test("structural and harmless numbers are NOT treated as specifications", () => {
  // A blanket ban on digits would mangle ordinary procedure prose. Only
  // unit-bearing spec claims are gated.
  for (const text of [
    "Step 3: remove the two bolts.",
    "Remove the 4 fasteners holding the cover.",
    "See page 14, section 2.",
    "Repeat for cylinders 1 and 4.",
    "There are 6 clips in total.",
  ]) {
    assert.deepEqual(extractSpecNumbers(text), [], `should not gate: ${text}`);
  }
});

test("a numbered step list passes the detector untouched", () => {
  const result = checkClaimNumbers("Step 1: loosen the two bolts. Step 2: remove the cover.", "");
  assert.equal(result.grounded, true);
});

// ---- Numeric anomaly detector: grounding ----

test("a spec present in the evidence is grounded", () => {
  const result = checkClaimNumbers("Torque the drain plug to 37 Nm.", chunk().chunkText);
  assert.equal(result.grounded, true);
});

test("a converted figure is not grounded; the figure printed in the claim's unit is", () => {
  // Owner decision D1 (2026-10-19), reversing what this test used to pin: the
  // verifier no longer converts. These manuals print a torque in every unit they
  // support, so a figure the quote does not print is the model's arithmetic, not
  // the manual's, and must not be called verified.
  for (const claim of ["Torque the drain plug to 27 ft-lb.", "377 kgf-cm", "327 in-lbf"]) {
    assert.equal(checkClaimNumbers(claim, "Torque : 37 N·m").grounded, false, claim);
  }

  const table = "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)";

  for (const claim of [
    "Torque the drain plug to 27 ft-lbf.",
    "Torque the drain plug to 27 ft-lb.",
    "377 kgf-cm",
    "37 N·m",
    "37 N*m",
    "37 newton meters",
  ]) {
    assert.equal(checkClaimNumbers(claim, table).grounded, true, claim);
  }
});

test("the torque and capacity spellings of manuals and owners are detected (3B-01)", () => {
  // Each of these used to be invisible, so the claim carried "no specification"
  // and its number was never checked at all.
  for (const [text, value, unit] of [
    ["50 ft-lbs", 50, "ft-lbs"],
    ["76 ft lbs", 76, "ft lbs"],
    ["76 ft.*lbf", 76, "ft.*lbf"],
    ["76 ft. lbs", 76, "ft. lbs"],
    ["76 lb-ft", 76, "lb-ft"],
    ["76 lbf·ft", 76, "lbf·ft"],
    ["27 foot-pounds", 27, "foot-pounds"],
    ["44 in.*lbf", 44, "in.*lbf"],
    ["37 newton-meters", 37, "newton-meters"],
    ["4.2 L", 4.2, "L"],
    ["4.2L", 4.2, "L"],
    ["5.5 qts", 5.5, "qts"],
    ["4.4 US qts", 4.4, "US qts"],
    ["3.7 Imp. qts", 3.7, "Imp. qts"],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(`Specification: ${text}.`).map((spec) => ({ value: spec.value, unit: spec.unit })),
      [{ value, unit }],
      text
    );
  }

  // The litre symbol is case-sensitive and is not the start of a word.
  for (const text of ["Remove the 2 L-shaped brackets.", "Loosen the 2 LH bolts.", "Use 4 Lines."]) {
    assert.deepEqual(extractSpecNumbers(text), [], text);
  }

  const lugNut = "Wheel lug nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf)";
  const oil = "Engine oil capacity with oil filter change 4.2 liters (4.4 US qts, 3.7 Imp. qts)";

  for (const [claim, quote, grounded] of [
    ["The wheel lug nut torque is 76 ft-lbs.", lugNut, true],
    ["The wheel lug nut torque is 76 lb-ft.", lugNut, true],
    ["The wheel lug nut torque is 50 ft-lbs.", lugNut, false],
    ["The engine oil capacity is 4.4 qts.", oil, true],
    ["The engine oil capacity is 4.4 US quarts.", oil, true],
    ["The engine oil capacity is 3.7 Imp. quarts.", oil, true],
    // A US owner reading "3.7 qts" would underfill by about 0.7 L.
    ["The engine oil capacity is 3.7 qts.", oil, false],
    ["The engine oil capacity is 4.2 L.", oil, true],
    ["The engine oil capacity is 5.5 L.", oil, false],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, grounded, claim);
  }
});

test("an engine designation is a name, and a bare L in a quote counts only for a volume", () => {
  // Found by the Stage 2 live eval's replay: the model copies the vehicle
  // descriptor "L4 1.8L 2ZR-FE" into its claims and gaps, and the bare litre
  // symbol read it as 1.8 litres. In the corpus every glued one-decimal litre
  // figure is an engine (1.8L or 2.4L), and a spaced "2 L" is a gear position or
  // a wire colour, never a capacity.
  for (const text of [
    "For the 2009 Toyota Corolla L4 1.8L 2ZR-FE, see below.",
    "Toyota Corolla L4-1.8L (2ZR-FE).",
    "Connector (2.4L: TOP OF ENGINE)",
    "Applies to the 1.8L 2ZR-FE engine.",
    "W/ smart key system (1.8L)",
  ]) {
    assert.deepEqual(extractSpecNumbers(text), [], text);
    assert.equal(redactSpecNumbers(text), text, text);
  }

  // A capacity is still a volume, glued or not.
  for (const [text, value] of [
    ["Refill with 4.7 L of oil.", 4.7],
    ["Capacity 4.2L.", 4.2],
    ["Fill 2.4L of coolant.", 2.4],
  ]) {
    assert.deepEqual(extractSpecNumbers(text).map((spec) => spec.value), [value], text);
  }

  // The descriptor is not an unreadable figure either.
  assert.deepEqual(
    checkUnrecognizedFigures(
      "For the 2009 Toyota Corolla L4 1.8L 2ZR-FE, the oil pan drain plug torque is 37 N*m.",
      "Oil pan drain plug torque 37 N*m"
    ),
    { grounded: true, unsupported: [] }
  );

  // A bare L in the quote no longer switches off the header fallback for
  // another unit, and still gates a volume claim.
  const wiring = "Specified torque (N*m): bracket bolt 37. Wire 2 L to terminal 3";

  assert.equal(checkClaimNumbers("The bracket bolt torque is 37 N*m.", wiring).grounded, true);
  assert.equal(checkClaimNumbers("The bracket bolt torque is 39 N*m.", wiring).grounded, false);
  assert.equal(checkClaimNumbers("The capacity is 4.2 L.", "Capacity 4.2 L").grounded, true);
  assert.equal(checkClaimNumbers("The capacity is 5.5 L.", "Capacity 4.2 L").grounded, false);
});

test("kgf/cm2 in every printed form is a pressure, not a torque (1A-13)", () => {
  // The ASCII "2" defeated the unit's word boundary, so "kgf/cm2" and the
  // manuals' "kgf*cm2" went undetected, and "kgf/cm²" was read as the kgf*cm
  // torque unit.
  for (const text of ["3.1 kgf/cm2", "3.1 kgf/cm²", "3.1 kgf*cm2", "3.1 kgf·cm²", "3.1 kg/cm2"]) {
    assert.deepEqual(
      extractSpecNumbers(`Fuel pressure ${text}.`).map((spec) => spec.value),
      [3.1],
      text
    );
  }

  const fuel = "Fuel pressure 304 to 343 kPa (3.1 to 3.5 kgf*cm2, 44.1 to 49.7 psi)";

  for (const [claim, grounded] of [
    ["The fuel pressure is 3.1 to 3.5 kgf/cm2.", true],
    ["The fuel pressure is 3.5 kgf/cm².", true],
    ["The fuel pressure is 5.5 kgf/cm2.", false],
    // The torque spelling is a different unit, so it cannot borrow the figure.
    ["The fuel pressure is 3.1 kgf*cm.", false],
  ]) {
    assert.equal(checkClaimNumbers(claim, fuel).grounded, grounded, claim);
  }

  // And a pressure claim gets the pressure subject guard.
  assert.deepEqual(checkClaimSubject("The fuel pressure is 3.1 kgf/cm2.", "Oil pressure 3.1 kgf/cm2"), {
    grounded: false,
    checked: true,
    subject: "fuel",
  });

  // The torque unit is still a torque.
  assert.equal(checkClaimNumbers("The bolt torque is 377 kgf*cm.", "Torque 37 N*m (377 kgf*cm)").grounded, true);
});

test("inches, miles, angles, percentages, kV, mΩ, and MΩ are detected (1A-04)", () => {
  for (const [text, value, unit] of [
    ["0.906 in.", 0.906, "in."],
    ["(0.906 in)", 0.906, "in"],
    ["0.906 inches", 0.906, "inches"],
    ["100,000 miles", 100000, "miles"],
    ["160,000 km", 160000, "km"],
    ["an additional 90°", 90, "°"],
    ["an additional 90 degrees", 90, "degrees"],
    ["a 50% mixture", 50, "%"],
    ["35 kV", 35, "kV"],
    [`5 m${OMEGA}`, 5, `m${OMEGA}`],
    [`1 M${OMEGA}`, 1, `M${OMEGA}`],
    ["2 megohms", 2, "megohms"],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(`Specification: ${text} here.`).map((spec) => ({ value: spec.value, unit: spec.unit })),
      [{ value, unit }],
      text
    );
  }

  // The preposition "in", an in.Hg vacuum, and a temperature are not these units.
  for (const [text, expected] of [
    ["Install 2 in the bracket.", []],
    ["Vacuum 17.7 in.Hg.", []],
    ["Coolant at 90°C.", [{ value: 90, unit: "°C" }]],
    ["Coolant at 90 degrees Celsius.", [{ value: 90, unit: "degrees Celsius" }]],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(text).map((spec) => ({ value: spec.value, unit: spec.unit })),
      expected,
      text
    );
  }

  for (const [claim, quote, grounded] of [
    ["The minimum thickness is 0.906 in.", "Minimum thickness 23.0 mm (0.906 in.)", true],
    ["The minimum thickness is 0.800 in.", "Minimum thickness 23.0 mm (0.906 in.)", false],
    ["Replace the coolant at 100,000 miles.", "Replace the coolant at the first 100,000 miles", true],
    ["Replace the coolant every 30,000 miles.", "Replace the coolant at the first 100,000 miles", false],
    ["Turn the bolts a further 90 degrees.", "Tighten the bolts an additional 90°", true],
    ["Turn the bolts a further 180°.", "Tighten the bolts an additional 90°", false],
    ["Use a 50% coolant mixture.", "Coolant concentration 50%", true],
    ["Use a 60% coolant mixture.", "Coolant concentration 50%", false],
    // The angle is not a temperature, nor the reverse.
    ["Turn the bolt a further 90°.", "Hold the coolant at 90°C", false],
    // Spellings of one temperature unit match each other (1A-12 I1 and I2).
    ["The coolant temperature is 90°C.", "Coolant temperature 90 ° C", true],
    ["The coolant temperature is 90 deg C.", "Coolant temperature 90°C", true],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, grounded, claim);
  }
});

test("an invented spec is flagged even when the quote is real", () => {
  const result = checkClaimNumbers("Torque the drain plug to 54 Nm.", chunk().chunkText);

  assert.equal(result.grounded, false);
  assert.ok(result.unsupported.some((entry) => entry.includes("54")));
});

test("the same number with an unrelated unit is not treated as grounded", () => {
  const result = checkClaimNumbers("Set tire pressure to 37 psi.", "Torque : 37 N·m");

  assert.equal(result.grounded, false);
  assert.ok(result.unsupported.some((entry) => entry.includes("37 psi")));
});

test("a viscosity grade must literally appear", () => {
  assert.equal(checkClaimNumbers("Use 5W-30 oil.", "Standard oil grade 5W-30").grounded, true);
  assert.equal(checkClaimNumbers("Use 0W-20 oil.", "Standard oil grade 5W-30").grounded, false);
});

// ---- Full verification ----

test("a verified claim survives and cites the mapped chunk", () => {
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The oil drain plug torque is 37 Nm.",
          sourceId: "S1",
          evidenceQuote:
            "Clean and install the oil drain plug with a new gasket. Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
        },
      ],
    }),
    [chunk()]
  );

  assert.equal(result.documentSupported.length, 1);
  assert.equal(result.documentSupported[0].pageNumber, 1);
  assert.equal(result.gaps.length, 0);
  assert.equal(result.rejected.length, 0);
});

test("a claim whose quote is not in the cited chunk becomes a gap", () => {
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The oil drain plug torque is 37 Nm.",
          sourceId: "S1",
          evidenceQuote: "Torque the drain plug to thirty-seven newton metres",
        },
      ],
    }),
    [chunk()]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "quote_not_in_source");
  assert.match(result.gaps[0], /Unverified/);
});

test("a claim naming an unknown source becomes a gap", () => {
  const result = verifyEvidence(
    payload({
      documentSupported: [{ claim: "x", sourceId: "S9", evidenceQuote: "Torque : 37 Nm" }],
    }),
    [chunk()]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "unknown_source");
});

test("a real quote with an invented number is rejected as a numeric anomaly", () => {
  // The dangerous case: the quote IS in the document, but the claim states a
  // value the quote does not contain.
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "Torque the drain plug to 54 Nm.",
          sourceId: "S1",
          evidenceQuote: "Clean and install the oil drain plug with a new gasket.",
        },
      ],
    }),
    [chunk()]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "numeric_anomaly");
  // The failing value must NOT be reprinted: putting it in a gap would render
  // the ungrounded number again, just under a different heading.
  assert.doesNotMatch(result.gaps[0], /54/);
  assert.match(result.gaps[0], /\[unverified value\]/);
  // The detail is retained server-side for diagnosis.
  assert.ok(result.rejected[0].unsupported.some((entry) => entry.includes("54")));
});

test("a torque claim citing a different subject with the same value is rejected", () => {
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "Torque the oil filter cap to 37 Nm.",
          sourceId: "S1",
          evidenceQuote:
            "Clean and install the oil drain plug with a new gasket. Torque : 37 Nm",
        },
      ],
    }),
    [chunk()]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
  assert.doesNotMatch(result.gaps.join(" "), /37 Nm/);
});

test("the subject guard also covers asterisk-formatted torque units from PDF text", () => {
  const quote = "The oil drain plug torque is 37 N*m.";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "Torque the oil filter cap to 37 N*m.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(extractSpecNumbers("37 N*m").length, 1);
  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
});

test("a volume claim citing a different system with the same figure is rejected", () => {
  // The number is real and the quote is real -- but 4.2 liters of coolant does
  // not establish the engine oil capacity.
  const quote = "Coolant capacity: 4.2 liters";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The engine oil capacity is 4.2 liters.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
  assert.doesNotMatch(result.gaps.join(" "), /4\.2 liters/);
});

test("a pressure claim citing the other axle with the same figure is rejected", () => {
  const quote = "Rear tire pressure: 220 kPa";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The front tire pressure is 220 kPa.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
  assert.doesNotMatch(result.gaps.join(" "), /220 kPa/);
});

test("a length claim citing a different component with the same figure is rejected", () => {
  const quote = "Rear brake pad minimum thickness: 1.0 mm";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The front brake pad thickness is 1.0 mm.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
});

test("the widened subject guard still accepts a matching non-torque subject", () => {
  // Fail-closed must not mean fail-always: the same component in claim and quote
  // passes, including the imperative "inflate ... to <value>" shape.
  const cases = [
    ["The engine oil capacity is 4.2 liters.", "Engine oil capacity (with filter): 4.2 liters"],
    ["Inflate the front tires to 220 kPa.", "Front tires: 220 kPa cold"],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("a voltage claim citing a different circuit with the same reading is rejected", () => {
  // 13.5 V at the charging system and 13.5 V at the battery are not the same
  // measurement, and the numeric check alone cannot tell them apart.
  const quote = "Charging system output: 13.5 volts at idle";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The battery voltage should read 13.5 volts.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
  assert.doesNotMatch(result.gaps.join(" "), /13\.5 volts/);
});

test("a resistance claim citing a different sensor with the same figure is rejected", () => {
  const quote = "Intake air temperature sensor resistance: 2.4 kilohms";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The engine coolant temperature sensor resistance is 2.4 kilohms.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
});

test("an rpm claim citing a different system with the same figure is rejected", () => {
  const quote = "Maximum cooling fan speed: 700 rpm";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The idle speed is 700 rpm.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
});

test("a temperature claim citing a different component with the same figure is rejected", () => {
  const quote = "Engine oil temperature warning threshold: 82°C";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The thermostat opening temperature is 82°C.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
});

test("the guard covers the spaced unit spellings these manuals print too", () => {
  // "20 deg C", "180 degrees F", and "5 k ohms" are the same specifications as
  // "20°C" and "5 kilohms". A guard that silently covered only the unspaced
  // form would look complete while leaving the printed form ungated.
  const cases = [
    [
      "The thermostat opening temperature is 180 degrees F.",
      "Engine oil temperature warning threshold: 180 degrees F",
    ],
    [
      "The thermostat opening temperature is 82 deg C.",
      "Engine oil temperature warning threshold: 82 deg C",
    ],
    [
      "The engine coolant temperature sensor resistance is 5 k ohms.",
      "Intake air temperature sensor resistance: 5 k ohms",
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "subject_mismatch", claim);
  }
});

test("the electrical, speed, and temperature guards still accept a matching subject", () => {
  // Fail-closed must not mean fail-always: the same component in claim and quote
  // passes, exactly as it does for the four measurement families.
  const cases = [
    ["The battery voltage should read 12.6 volts.", "Battery voltage (engine off): 12.6 volts"],
    [
      "The engine coolant temperature sensor resistance is 2.4 kilohms.",
      "Engine coolant temperature sensor resistance: 2.4 kilohms",
    ],
    ["The idle speed is 700 rpm.", "Idle speed: 700 rpm"],
    ["The thermostat opening temperature is 82°C.", "Thermostat opening temperature: 82°C"],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("a claim shape with no parsable subject keeps the numeric check only", () => {
  // The guard reads a named part out of a small set of sentence shapes. When it
  // cannot, it does not guess: the quote and numeric checks still stand alone.
  // Volts are guarded, but "produces ... volts" names no head noun, so this
  // passes even though the claim says alternator and the quote says charging
  // system -- a documented limit, not an endorsement.
  const quote = "Charging system output: 14.5 volts at idle";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The alternator produces 14.5 volts at idle.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.rejected.length, 0);
  assert.equal(result.documentSupported.length, 1);
});

test("current in amps keeps only the numeric check, not the subject guard", () => {
  // Ordinary current wording ("draws 150 amps", "current draw") gives the
  // head-noun parser nothing to read, so amps were never meaningfully subject
  // guarded. The only way one got a subject was by borrowing an unrelated noun:
  // here "speed" would yield the subject "cooling fan current at high", which is
  // not a part name. Claiming that as coverage would overstate the guard.
  const quote = "Radiator fan motor draw: 15 amps";
  const wrongPart = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The cooling fan current at high speed is 15 amps.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(wrongPart.rejected.length, 0);
  assert.equal(wrongPart.documentSupported.length, 1);

  // The pre-existing numeric detector still recognizes amps: an invented value
  // is rejected exactly as before.
  const inventedValue = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The radiator fan motor draw is 25 amps.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(inventedValue.documentSupported.length, 0);
  assert.equal(inventedValue.rejected[0].reason, "numeric_anomaly");
});

test("a measurement-family claim keeps its own subject when it also names a temperature", () => {
  // The new head nouns must not steal the subject from the families that
  // already had one: "capacity" still decides this claim, not "temperature".
  const quote = "Engine oil capacity (with filter): 4.2 liters";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The engine oil capacity is 4.2 liters at operating temperature.",
          sourceId: "S1",
          evidenceQuote: quote,
        },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.rejected.length, 0);
  assert.equal(result.documentSupported.length, 1);
});

test("a qualifier naming another guarded family no longer steals the subject", () => {
  // Regression: the four non-convertible head nouns were passed as one list, and
  // extractSpecSubject takes the LAST noun in the clause. So "at operating
  // temperature" hijacked a voltage claim, which then failed to match its own
  // quote and was rejected as subject_mismatch. Each detected unit family must
  // contribute only its own noun.
  const cases = [
    ["The battery voltage at operating temperature is 12.6 volts.", "Battery voltage: 12.6 volts"],
    ["The circuit resistance at operating temperature is 5 ohms.", "Circuit resistance: 5 ohms"],
    ["The idle speed at operating temperature is 700 rpm.", "Idle speed: 700 rpm"],
    ["The coolant temperature at idle speed is 82 degrees C.", "Coolant temperature: 82 degrees C"],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("the qualifier shape still rejects a genuinely wrong component", () => {
  // Narrowing the noun list must not turn the guard fail-open: the same sentence
  // shape still has to catch a claim naming a part its quote does not name.
  const cases = [
    [
      "The battery voltage at operating temperature is 13.5 volts.",
      "Charging system output: 13.5 volts at idle",
    ],
    ["The idle speed at operating temperature is 700 rpm.", "Maximum cooling fan speed: 700 rpm"],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "subject_mismatch", claim);
  }
});

// ---- N4: electrical unit symbols ----
//
// Manuals print electrical specifications as symbols more often than as words:
// "11 to 14 V", "500 mV", "12 Ω", "2.4 kΩ". Until symbols were detected, an
// invented value or a wrong component written that way passed as if the claim
// held no specification at all.

// Built from code points: the two ohm characters are indistinguishable on screen.
const OMEGA = String.fromCharCode(0x03a9); // Greek capital omega, the usual ohm symbol
const OHM_SIGN = String.fromCharCode(0x2126); // the dedicated ohm sign, a different code point
const NBSP = String.fromCharCode(0x00a0); // nonbreaking space

const verifySingleClaim = (claim, quote) =>
  verifyEvidence(payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }), [
    chunk({ chunkText: quote }),
  ]);

test("V, mV, Ω, and kΩ are detected in the spacing forms extracted PDF text uses", () => {
  // A normal space, a nonbreaking space, or no space at all can sit between a
  // value and its symbol, and the ohm symbol arrives as either code point.
  const cases = [
    ["12.6 V", 12.6, "V"],
    ["12.6V", 12.6, "V"],
    [`12.6${NBSP}V`, 12.6, "V"],
    ["500 mV", 500, "mV"],
    ["500mV", 500, "mV"],
    [`12 ${OMEGA}`, 12, OMEGA],
    [`12${OMEGA}`, 12, OMEGA],
    [`12 ${OHM_SIGN}`, 12, OHM_SIGN],
    [`2.4 k${OMEGA}`, 2.4, `k${OMEGA}`],
    [`2.4k${OMEGA}`, 2.4, `k${OMEGA}`],
    [`2.4 k ${OMEGA}`, 2.4, `k ${OMEGA}`],
  ];

  for (const [text, value, unit] of cases) {
    const specs = extractSpecNumbers(`Standard: ${text}.`);

    assert.deepEqual(
      specs.map((spec) => ({ value: spec.value, unit: spec.unit })),
      [{ value, unit }],
      text
    );
  }
});

test("lowercase v, megavolts, and words starting with V are not read as a voltage", () => {
  // Symbols are matched case-sensitively on purpose. Reading every lowercase "v"
  // after a number as volts would gate ordinary prose, and "MV" is megavolts,
  // not millivolts. A bare lowercase "12 v" is deliberately not read as volts
  // either: that is a documented limit, not an oversight.
  for (const text of [
    "Connect the 2 vacuum hoses.",
    "Compare 2 vs 3 bolts.",
    "Check for 12 v at the fuse.",
    "The meter showed 500 MV.",
    "Replace the 2 V-belts.",
    "Inspect the 2 VVT sensors.",
  ]) {
    assert.deepEqual(extractSpecNumbers(text), [], text);
  }
});

test("a symbol value inside an identifier is not read as a specification", () => {
  // A connector or code name ending in digits and "V" is not a voltage, and a
  // decimal inside one must not restart as a partial value ("M1.5V" -> "5V"). A
  // value standing on its own, or wrapped in punctuation, still is.
  for (const [text, value, unit] of [
    ["Battery reads 12V.", 12, "V"],
    [`Resistance is 2${OMEGA}.`, 2, OMEGA],
    ["Battery reads (12V) at rest.", 12, "V"],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(text).map((spec) => ({ value: spec.value, unit: spec.unit })),
      [{ value, unit }],
      text
    );
  }

  for (const text of [
    "Connector M12V is behind the dash.",
    "Code P012V is stored.",
    "Model M1.5V label.",
  ]) {
    assert.deepEqual(extractSpecNumbers(text), [], text);
  }

  const result = verifySingleClaim(
    "Unplug connector M12V before testing.",
    "Unplug the connector before testing."
  );

  assert.equal(result.rejected.length, 0);
  assert.equal(result.documentSupported.length, 1);
});

test("a hyphen before a symbol value keeps ranges and signed values checked", () => {
  // The identifier boundary deliberately does not refuse a preceding hyphen.
  // Hiding "16V" in "9-16V" or "9 V" in "-9 V" would leave nothing to check and
  // let a fabricated value pass. "B-12V" still reads as "12 V" for the same
  // reason: an extra rejection, never a false verification. Both ends of a range
  // are read now, and a leading minus is kept (1A-10); these used to be
  // documented limits.
  for (const [text, raws] of [
    ["Charging voltage: 9-16V.", ["9V", "16V"]],
    ["Charging voltage: 13.2-16.8V.", ["13.2V", "16.8V"]],
    ["Reference is -9 V.", ["-9 V"]],
    ["Connector B-12V is behind the dash.", ["12V"]],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(text).map((spec) => spec.raw),
      raws,
      text
    );
  }

  for (const [claim, quote, unsupported] of [
    ["Charging voltage should be 9-16V.", "Charging voltage: 9-14V", ["16V"]],
    ["Charging voltage should be 13.2-16.8V.", "Charging voltage: 13.2-14.8V", ["16.8V"]],
    ["Charging voltage should be 9-14V.", "Charging voltage: 11-14V", ["9V"]],
    ["Reference should be -9 V.", "Reference: -5 V", ["-9 V"]],
    ["Reference should be -5 V.", "Reference: 5 V", ["-5 V"]],
    ["Reference should be 5 V.", "Reference: -5 V", ["5 V"]],
  ]) {
    assert.deepEqual(
      checkClaimNumbers(claim, quote),
      { grounded: false, unsupported },
      claim
    );
  }
});

test("both ends of a range are specifications in the range's unit (1A-10)", () => {
  // Only the number touching the unit used to be read, so a wrong lower bound
  // passed and a correct one could never be verified.
  for (const [text, values] of [
    ["Standard voltage 10.5 to 14 V", [10.5, 14]],
    ["Thermostat opening 80 to 84 °C (176 to 183 °F)", [80, 84, 176, 183]],
    ["Fuel pressure 304 to 343 kPa", [304, 343]],
    ["Gap 1.0–1.1 mm", [1, 1.1]],
    ["Gap 1.0 ~ 1.1 mm", [1, 1.1]],
    ["Fast idle 1,500-2,000 rpm", [1500, 2000]],
    ["Hold between 80 and 84 °C", [80, 84]],
    ["Ambient -40 to -10 °C", [-40, -10]],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(text).map((spec) => spec.value),
      values,
      text
    );
  }

  // A dash used as punctuation, and an identifier, are not the low end of a range.
  for (const [text, values] of [
    ["Bolt 1 - 37 N*m", [37]],
    ["Use an M10-1.25 mm bolt", [1.25]],
  ]) {
    assert.deepEqual(
      extractSpecNumbers(text).map((spec) => spec.value),
      values,
      text
    );
  }

  // Either printed end supports a claim stating that one value, and a claimed
  // range needs both of its ends printed.
  const quote = "Thermostat valve opening temperature 80 to 84 °C";

  for (const [claim, grounded] of [
    ["The thermostat opens at 80 °C.", true],
    ["The thermostat is fully open at 84 °C.", true],
    ["The thermostat opens between 80 and 84 °C.", true],
    ["The thermostat opens at 80 to 84 °C.", true],
    ["The thermostat opens at 76 to 84 °C.", false],
    ["The thermostat opens at 80 to 88 °C.", false],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, grounded, claim);
  }

  // A redacted range loses both of its ends, not just the one touching the unit.
  assert.equal(
    redactSpecNumbers("The standard voltage is 10.5 to 14 V."),
    "The standard voltage is [unverified value]."
  );
});

test("a matching electrical-symbol claim is verified, not merely invisible", () => {
  // These claims were also accepted before symbols were detected -- but only
  // because the verifier saw no specification to check. `checked` proves the
  // subject guard actually ran and passed.
  const cases = [
    ["The battery voltage is 12.6 V.", "Battery voltage (engine off): 12.6 V"],
    ["The battery voltage is 12.6V.", `Battery voltage (engine off): 12.6${NBSP}V`],
    ["The heated oxygen sensor voltage is 500 mV.", "Heated oxygen sensor voltage: 500 mV"],
    [`The fuel injector resistance is 12 ${OMEGA}.`, `Fuel injector resistance: 12 ${OMEGA}`],
    [`The fuel injector resistance is 12 ${OMEGA}.`, `Fuel injector resistance: 12 ${OHM_SIGN}`],
    [
      `The engine coolant temperature sensor resistance is 2 k${OMEGA}.`,
      `Engine coolant temperature sensor resistance: 2 k${OMEGA}`,
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
    assert.equal(checkClaimSubject(claim, quote).checked, true, claim);
  }
});

test("a qualifier naming another guarded family does not steal a symbol claim's subject", () => {
  // PR #136's regression, re-proven through the symbol path: "V" contributes only
  // "voltage", so "at operating temperature" cannot hijack the parse and reject
  // the claim against its own quote.
  const claim = "The battery voltage at operating temperature is 12.6 V.";
  const quote = "Battery voltage: 12.6 V";
  const result = verifySingleClaim(claim, quote);

  assert.equal(result.rejected.length, 0);
  assert.equal(result.documentSupported.length, 1);
  assert.deepEqual(checkClaimSubject(claim, quote), {
    grounded: true,
    checked: true,
    subject: "battery",
  });
});

test("an invented electrical-symbol value is rejected and not reprinted", () => {
  const cases = [
    ["The battery voltage is 14.2 V.", "Battery voltage (engine off): 12.6 V", /14\.2/],
    [`The fuel injector resistance is 16 ${OMEGA}.`, `Fuel injector resistance: 12 ${OMEGA}`, /16/],
  ];

  for (const [claim, quote, invented] of cases) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "numeric_anomaly", claim);
    assert.doesNotMatch(result.gaps.join(" "), invented, claim);
  }
});

test("an electrical-symbol claim citing a different component is rejected", () => {
  const cases = [
    ["The battery voltage is 13.5 V.", "Charging system output: 13.5 V at idle"],
    [`The fuel injector resistance is 12 ${OMEGA}.`, `Ignition coil primary resistance: 12 ${OMEGA}`],
    [
      `The engine coolant temperature sensor resistance is 2.4 k${OMEGA}.`,
      `Intake air temperature sensor resistance: 2.4 k${OMEGA}`,
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "subject_mismatch", claim);
  }
});

test("mV is not V, and kΩ is not Ω", () => {
  // Each pair differs by a factor of a thousand and neither is converted into
  // the other, so a claim naming the wrong symbol cannot borrow the figure.
  const cases = [
    ["The heated oxygen sensor voltage is 500 V.", "Heated oxygen sensor voltage: 500 mV"],
    [
      `The engine coolant temperature sensor resistance is 2 ${OMEGA}.`,
      `Engine coolant temperature sensor resistance: 2 k${OMEGA}`,
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "numeric_anomaly", claim);
  }
});

test("a spelled-out unit and its symbol still verify against each other", () => {
  // Detecting a symbol in the QUOTE must not break claims that were passing: a
  // quote printing "12.6 V" still supports "12.6 volts", and the reverse.
  const cases = [
    ["The battery voltage is 12.6 volts.", "Battery voltage (engine off): 12.6 V"],
    ["The battery voltage is 12.6 V.", "Battery voltage (engine off): 12.6 volts"],
    ["The heated oxygen sensor voltage is 500 millivolts.", "Heated oxygen sensor voltage: 500 mV"],
    ["The fuel injector resistance is 12 ohms.", `Fuel injector resistance: 12 ${OMEGA}`],
    [
      "The engine coolant temperature sensor resistance is 2.4 kilohms.",
      `Engine coolant temperature sensor resistance: 2.4 k${OMEGA}`,
    ],
    [
      `The engine coolant temperature sensor resistance is 2.4 k${OMEGA}.`,
      "Engine coolant temperature sensor resistance: 2.4 kOhm",
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("the ASCII ohm spellings were already covered and still are", () => {
  // "ohm", "kohm", and "kOhm" already matched the case-insensitive unit pattern
  // before symbols were added. This pins that; it does not extend it.
  for (const [text, value] of [
    ["5 ohm", 5],
    ["2.4 kohm", 2.4],
    ["2.4 kOhm", 2.4],
  ]) {
    assert.equal(extractSpecNumbers(text)[0]?.value, value, text);
  }

  const result = verifySingleClaim(
    "The engine coolant temperature sensor resistance is 2.4 kOhm.",
    "Intake air temperature sensor resistance: 2.4 kOhm"
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
});

// ---- N4: electrical values must equal the printed value ----
//
// Electrical readings were the first family held to the printed value: the
// max(0.51 absolute, 2% relative) tolerance let 0.9 V pass against a printed
// 0.5 V, 12.4 V against a printed 12.6 V (a battery at 75% charge, not 100%),
// and 12 Ω against a printed 12.4 Ω. Volts, millivolts, ohms, kilohms, amps,
// and milliamps -- spelled out or as a symbol -- need the printed number itself,
// and since owner decision D1 every other unit does too. "Exact" is NUMERIC
// equality: 12.40 and 12.4 are the same number.

test("an electrical value near, but not equal to, the printed value is not grounded", () => {
  const cases = [
    ["The sensor output is 0.9 V.", "Sensor output: 0.5 V"],
    ["The battery voltage is 12.4 V.", "Battery voltage (engine off): 12.6 V"],
    ["The battery voltage is 12.4 volts.", "Battery voltage (engine off): 12.6 volts"],
    ["The heated oxygen sensor voltage is 450 mV.", "Heated oxygen sensor voltage: 455 mV"],
    ["The heated oxygen sensor voltage is 450 millivolts.", "Heated oxygen sensor voltage: 455 millivolts"],
    [`The resistance is 12 ${OMEGA}.`, `Standard resistance: 12.5 ${OMEGA}`],
    ["The resistance is 12 ohms.", "Standard resistance: 12.5 ohms"],
    [`The sensor resistance is 2.3 k${OMEGA}.`, `Sensor resistance: 2.4 k${OMEGA}`],
    ["The sensor resistance is 2.3 kilohms.", "Sensor resistance: 2.4 kilohms"],
  ];

  for (const [claim, quote] of cases) {
    const result = checkClaimNumbers(claim, quote);

    assert.equal(result.grounded, false, `${claim} | ${quote}`);
    assert.equal(result.unsupported.length, 1, claim);
  }
});

test("a value inside a printed range is not grounded unless it is printed", () => {
  // The fuel injector table prints "11.6 to 12.4 Ω". A claim of 12 Ω is a
  // number the page never states, even though it falls inside the range.
  const quote = `Fuel injector resistance: 11.6 to 12.4 ${OMEGA} at 20°C (68°F)`;
  const rounded = verifySingleClaim(`The fuel injector resistance is 12 ${OMEGA}.`, quote);

  assert.equal(rounded.documentSupported.length, 0);
  assert.equal(rounded.rejected[0].reason, "numeric_anomaly");

  const printed = verifySingleClaim(`The fuel injector resistance is 12.4 ${OMEGA}.`, quote);

  assert.equal(printed.rejected.length, 0);
  assert.equal(printed.documentSupported.length, 1);
});

test("current in amps and milliamps must equal the printed value too", () => {
  const cases = [
    ["The radiator fan motor draw is 15.4 amps.", "Radiator fan motor draw: 15 amps"],
    ["The radiator fan motor draw is 15.4 amperes.", "Radiator fan motor draw: 15 amperes"],
    ["The parasitic draw limit is 49.5 milliamps.", "Parasitic draw limit: 50 milliamps"],
  ];

  for (const [claim, quote] of cases) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, false, `${claim} | ${quote}`);
  }

  assert.equal(
    checkClaimNumbers("The radiator fan motor draw is 15 amps.", "Radiator fan motor draw: 15 amps").grounded,
    true
  );
});

test("exact means numeric equality, so formatting differences still match", () => {
  // A text comparison would reject every one of these.
  const cases = [
    [`The resistance is 12.40 ${OMEGA}.`, `Standard resistance: 12.4 ${OMEGA}`],
    [`The resistance is 12.400 ${OMEGA}.`, `Standard resistance: 12.4 ${OMEGA}`],
    [`The resistance is 12.4 ${OMEGA}.`, `Standard resistance: 12.40 ${OMEGA}`],
    [`The resistance is 12.4 ${OHM_SIGN}.`, `Standard resistance: 12.40 ${OMEGA}`],
    ["The resistance is 12.40 ohms.", `Standard resistance: 12.4 ${OMEGA}`],
    ["The battery voltage is 12 V.", "Battery voltage: 12.0 V"],
    ["The battery voltage is 12.60 volts.", "Battery voltage: 12.6 V"],
    ["The battery voltage is 12,6 V.", "Battery voltage: 12.6 V"],
    ["The heated oxygen sensor voltage is 500.0 mV.", "Heated oxygen sensor voltage: 500 mV"],
    [`The sensor resistance is 2.40 k${OMEGA}.`, "Sensor resistance: 2.4 kilohms"],
    ["The radiator fan motor draw is 15.0 amps.", "Radiator fan motor draw: 15 amps"],
  ];

  for (const [claim, quote] of cases) {
    const result = checkClaimNumbers(claim, quote);

    assert.equal(result.grounded, true, `${claim} | ${quote} | ${JSON.stringify(result)}`);
  }
});

test("a comma before three digits groups thousands; before one or two it is a decimal mark", () => {
  // 3A-03: "12,6 V" above is the decimal 12.6, and it must stay one. But reading
  // EVERY comma as a decimal point made "1,500 kPa" the number 1.5, so a wrong
  // 1,000 kPa sat close to it and the correct "1500 kPa" was rejected (1A-02).
  for (const [text, value] of [
    ["Compression pressure 1,500 kPa", 1500],
    ["Torque 103 N*m (1,050 kgf*cm, 76 ft-lbf)", 1050],
    ["Fast idle speed 1,500 rpm", 1500],
    ["Battery voltage 12,6 V", 12.6],
    ["Battery voltage 12,60 V", 12.6],
    ["Clearance 0,05 mm", 0.05],
    ["Pressure 1,500.5 kPa", 1500.5],
  ]) {
    assert.ok(
      extractSpecNumbers(text).some((spec) => spec.value === value),
      `${text}: ${JSON.stringify(extractSpecNumbers(text))}`
    );
  }

  // A run-on like "1,5000" is not a number these manuals print. It is not
  // misread as 1.5 or as the 5000 behind the comma.
  assert.deepEqual(extractSpecNumbers("Reading 1,5000 kPa"), []);

  for (const [claim, quote, grounded] of [
    ["The fast idle speed is 1500 rpm.", "Fast idle speed 1,500 rpm", true],
    ["The fast idle speed is 1,500 rpm.", "Fast idle speed 1500 rpm", true],
    ["The compression pressure is 1,000 kPa.", "Compression pressure: Standard 1,500 kPa", false],
    ["The fast idle speed is 1,900 rpm.", "Fast idle speed 1,500 rpm", false],
    ["The compression pressure is 1500 kPa.", "Compression pressure (kPa): 1,500", true],
    ["The compression pressure is 1.5 kPa.", "Compression pressure (kPa): 1,500", false],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, grounded, `${claim} | ${quote}`);
  }
});

test("the bare-number fallback needs a header unit in the claim's unit (1A-03)", () => {
  // A quote with no unit-bearing figure used to ground any claim whose number
  // appeared anywhere in it -- a step sequence verified a torque.
  for (const [claim, quote] of [
    ["Tighten the bolts to 10 N*m.", "Tighten the bolts in the sequence shown, from 1 to 10."],
    ["Set the tire pressure to 37 psi.", "Torque (N·m): 37"],
    ["The terminal voltage is 14 V.", "Terminal voltage V 11 to 14"],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, false, `${claim} | ${quote}`);
  }

  // A flattened table carries its units as column headers: spelled units may
  // stand bare, a one-letter symbol only in brackets.
  const torqueTable = "Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 377 27";

  for (const [claim, quote] of [
    ["The oil pan drain plug torque is 37 N·m.", torqueTable],
    ["The oil pan drain plug torque is 27 ft-lbs.", torqueTable],
    ["The mounting bolt torque is 37 N·m.", "Torque (N·m): mounting bolt 37"],
    ["The terminal voltage is 14 V.", "Terminal voltage (V): 11 to 14"],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, true, `${claim} | ${quote}`);
  }
});

test("a bare table number needs the exact value for an electrical claim", () => {
  // Some tables print the unit only in a column header, so the row holds a bare
  // number and the quote carries no unit-bearing specification at all. The
  // fallback that compares against those bare numbers is exact for electrical
  // claims as well.
  const resistanceRow = `Standard resistance (${OMEGA}): injector 12.5`;

  assert.equal(checkClaimNumbers(`The injector resistance is 12 ${OMEGA}.`, resistanceRow).grounded, false);
  assert.equal(checkClaimNumbers(`The injector resistance is 12.5 ${OMEGA}.`, resistanceRow).grounded, true);
  assert.equal(checkClaimNumbers(`The injector resistance is 12.50 ${OMEGA}.`, resistanceRow).grounded, true);

  const voltageRow = "Terminal voltage (V): 11 to 14";

  assert.equal(checkClaimNumbers("The terminal voltage is 13.6 V.", voltageRow).grounded, false);
  assert.equal(checkClaimNumbers("The terminal voltage is 14 V.", voltageRow).grounded, true);
});

test("every unit needs the printed value, not a near one (1A-01)", () => {
  // Replaces "every other unit keeps the existing tolerance" (3A-01), which
  // pinned these same pairs as grounded. The max(0.51, 2%) tolerance it
  // protected accepted 0.5 mm against a printed 0.05 mm and 4.7 L against 4.2 L,
  // so the electrical rule now covers every unit (owner decision D1).
  const near = [
    ["Torque the drain plug to 37.5 Nm.", "Torque : 37 N·m"],
    ["The fuel pressure is 304 kPa.", "Fuel pressure: 300 kPa"],
    ["The engine oil capacity is 4.4 liters.", "Engine oil capacity: 4.2 liters"],
    ["The brake pad lining thickness is 1.2 mm.", "Brake pad lining thickness: 1.1 mm"],
    ["The thermostat opens at 83°C.", "Thermostat valve opening temperature: 84°C"],
    ["The idle speed is 710 rpm.", "Idle speed: 700 rpm"],
    ["The signal frequency is 50.5 Hz.", "Signal frequency: 50 Hz"],
    ["The maximum disc runout is 0.5 mm.", "Disc runout: Maximum 0.05 mm"],
  ];

  for (const [claim, quote] of near) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, false, `${claim} | ${quote}`);
  }

  // The printed number itself still matches, however it is formatted.
  const printed = [
    ["Torque the drain plug to 37.0 Nm.", "Torque : 37 N·m"],
    ["The fuel pressure is 300 kPa.", "Fuel pressure: 300 kPa"],
    ["The engine oil capacity is 4.20 liters.", "Engine oil capacity: 4.2 liters"],
    ["The maximum disc runout is 0.050 mm.", "Disc runout: Maximum 0.05 mm"],
    ["The thermostat opens at 84°C.", "Thermostat valve opening temperature: 84°C"],
    ["The idle speed is 700 rpm.", "Idle speed: 700 rpm"],
  ];

  for (const [claim, quote] of printed) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, true, `${claim} | ${quote}`);
  }

  // The bare-number fallback is exact as well.
  assert.equal(checkClaimNumbers("Torque to 37.4 Nm.", "Torque (N·m): 37").grounded, false);
  assert.equal(checkClaimNumbers("Torque to 37 Nm.", "Torque (N·m): 37").grounded, true);
});

// ---- N4: current symbols ----
//
// The manuals print current as "A" and "mA" -- heater-current thresholds, the
// throttle actuator, air-fuel ratio sensor current, and above all the fuse
// ratings on every wiring diagram ("10A", "30A HOT AT ALL TIMES"). Until these
// were detected, a claim of "0.5 A" passed with no numeric check at all. A fuse
// rating says nothing about any OTHER unit, though, so these symbols must leave
// torque, pressure, voltage, and every other check exactly as it was.

test("A and mA are detected as symbols in the forms extracted PDF text uses", () => {
  for (const [text, value, unit] of [
    ["0.3 A", 0.3, "A"],
    ["15A", 15, "A"],
    ["7.5A", 7.5, "A"],
    [`15${NBSP}A`, 15, "A"],
    ["(50 A)", 50, "A"],
    ["3.0 mA", 3, "mA"],
    ["3.6mA", 3.6, "mA"],
  ]) {
    const specs = extractSpecNumbers(`Standard: ${text} fuse.`);

    assert.deepEqual(
      specs.map((spec) => ({ value: spec.value, unit: spec.unit })),
      [{ value, unit }],
      text
    );
  }

  // Spelled "milliamperes" had slipped through: "milliamps" matched first and
  // then failed its word boundary.
  assert.deepEqual(
    extractSpecNumbers("Less than 1.0 milliamperes.").map((spec) => spec.value),
    [1]
  );
});

test("lowercase a, A/C and A/F, identifiers, and words starting with A are not read as current", () => {
  // Case-sensitive like the electrical symbols: a lowercase "a" would read the
  // refrigerant "HFC-134a" as 134 amps. A slash is refused after the symbol,
  // which the electrical symbols do not need, because "1 A/C" and "bank 1 A/F"
  // are part names here, never a current.
  for (const text of [
    "Charge with refrigerant HFC-134a.",
    "Inspect the bank 1 A/F sensor.",
    "Disconnect the 1 A/C pressure sensor.",
    "Connector M12A is behind the dash.",
    "Code P012A is stored.",
    "Remove the 2 ASSY bolts.",
  ]) {
    assert.deepEqual(extractSpecNumbers(text), [], text);
  }

  // The quote names bank 1 itself: a "1" the quote did not print would now be
  // rejected as an unrecognized figure, which is not what this test is about.
  const result = verifySingleClaim(
    "Inspect the bank 1 A/F sensor.",
    "Inspect the bank 1 air fuel ratio sensor. Standard voltage: 3.3 V"
  );

  assert.equal(result.rejected.length, 0);
  assert.equal(result.documentSupported.length, 1);
});

test("a current-symbol claim must equal a printed value", () => {
  const heater = "Heated oxygen sensor heater current less than 0.3 A (1 trip detection logic)";
  const afSensor = "Standard current: Less than 3.0 mA";
  const fuseBox = "HOT AT ALL TIMES 15A EFI 10A ECU-B";

  for (const [claim, quote] of [
    ["The heater current limit is 0.5 A.", heater],
    ["The heater current limit is 0.31 A.", heater],
    ["The sensor current must be less than 3.5 mA.", afSensor],
    ["The EFI fuse is rated 20 A.", fuseBox],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, false, `${claim} | ${quote}`);
  }

  for (const [claim, quote] of [
    ["The heater current limit is 0.3 A.", heater],
    ["The heater current limit is 0.30 A.", heater],
    ["The sensor current must be less than 3 mA.", afSensor],
    ["The EFI fuse is rated 15 A.", fuseBox],
    ["The EFI fuse is rated 15A.", fuseBox],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, true, `${claim} | ${quote}`);
  }
});

test("mA is not A", () => {
  // A factor of a thousand, never converted, exactly like mV and V.
  assert.equal(checkClaimNumbers("The draw is 300 mA.", "Standard current: 0.3 A").grounded, false);
  assert.equal(checkClaimNumbers("The draw is 0.3 A.", "Standard current: 300 mA").grounded, false);
});

test("a current symbol and its spelled-out unit verify against each other", () => {
  // The first quote is the charging-system check as printed. It also carries a
  // voltage, so before symbols were detected the spelled claim had no amp figure
  // to match and was rejected.
  const charging = "Standard current: 10 A or less Standard voltage: 13.2 to 14.8 V";

  for (const [claim, quote] of [
    ["The charging current should be 10 amps or less.", charging],
    ["The charging current should be 10 amperes or less.", charging],
    ["The radiator fan motor draw is 15 A.", "Radiator fan motor draw: 15 amps"],
    ["The sensor current is less than 3.0 milliamps.", "Standard current: Less than 3.0 mA"],
    ["The sensor current is less than 1.0 milliamperes.", "Standard current: Less than 1.0 mA"],
  ]) {
    assert.equal(checkClaimNumbers(claim, quote).grounded, true, `${claim} | ${quote}`);
  }

  assert.equal(checkClaimNumbers("The charging current is 10 milliamps.", charging).grounded, false);
});

test("a current claim cannot borrow a number printed in another unit", () => {
  // The quote's unit-bearing figure is a resistance, so "2" is not a current.
  assert.equal(
    checkClaimNumbers("The heater current is 2 A.", `Heater resistance: 2 ${OMEGA} at 20°C`).grounded,
    false
  );

  // A row whose unit sits only in a header still compares bare numbers, exactly.
  const ratingRow = "Fuse rating (A): EFI 15";

  assert.equal(checkClaimNumbers("The EFI fuse is 15 A.", ratingRow).grounded, true);
  assert.equal(checkClaimNumbers("The EFI fuse is 15.0 A.", ratingRow).grounded, true);
  assert.equal(checkClaimNumbers("The EFI fuse is 15.5 A.", ratingRow).grounded, false);
});

test("a current symbol in the quote leaves every other unit's check unchanged", () => {
  // Most wiring diagrams print a fuse rating and nothing else unit-bearing. Had
  // "10A" counted as the quote's specification, the header-table fallback would
  // have stopped for every torque, pressure, or voltage claim citing such a
  // page: measured on the real corpus, 667 chunks and 224,067 verdicts.
  const torqueRow = "Specified torque (N·m): mounting bolt 37. ECU-B 10A";
  const voltageRow = "Terminal voltage (V): 11 to 14. EFI 15A";

  assert.equal(checkClaimNumbers("The mounting bolt torque is 37 N·m.", torqueRow).grounded, true);
  assert.equal(checkClaimNumbers("The mounting bolt torque is 37.4 N·m.", torqueRow).grounded, false);
  assert.equal(checkClaimNumbers("The mounting bolt torque is 39 N·m.", torqueRow).grounded, false);
  assert.equal(checkClaimNumbers("The terminal voltage is 14 V.", voltageRow).grounded, true);
  assert.equal(checkClaimNumbers("The terminal voltage is 13.6 V.", voltageRow).grounded, false);

  // Nor can a current figure support another unit when the quote does print one.
  assert.equal(
    checkClaimNumbers("Torque the bracket bolt to 10 N·m.", "EFI 10A. Bracket bolt: 37 N·m").grounded,
    false
  );
});

test("an invented current value is rejected and not reprinted", () => {
  const result = verifySingleClaim("The EFI fuse is rated 20 A.", "HOT AT ALL TIMES 15A EFI");

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "numeric_anomaly");
  assert.doesNotMatch(result.gaps.join(" "), /20/);
});

test("unsourced guidance naming a current is removed, like any other specification", () => {
  const result = verifyEvidence(
    payload({ generalGuidance: ["Replace it with a 15A fuse of the same rating."] }),
    [chunk()]
  );

  assert.deepEqual(result.generalGuidance, []);
  assert.equal(result.rejected[0].reason, "unsourced_specification");
  assert.doesNotMatch(result.gaps.join(" "), /15/);
});

test("a current-symbol claim keeps only the numeric check, not the subject guard", () => {
  // As with spelled-out amps: current wording gives the head-noun parser no part
  // name to read, so no subject is claimed.
  assert.deepEqual(
    checkClaimSubject("The cooling fan current at high speed is 15 A.", "Radiator fan motor draw: 15 A"),
    { grounded: true, checked: false, subject: "" }
  );
});

// ---- Subject guard: word order and generic words (Experiment D, 2026-09-27) ----
//
// The first live answer eval after N4 found the subject guard rejecting CORRECT
// claims against their own verbatim quotes. Every part word was in the quote --
// just not as one unbroken run in the claim's order. The first and last pairs
// are real claim and quote text from that run, byte for byte; the two injector
// wordings were reproduced offline against the real table row.

test("a correct claim naming the part in a different word order is verified", () => {
  const cases = [
    // Live, 4 of 4 observations: the quote names the part after "of the".
    [
      "The thermostat valve opening temperature standard value is 80 to 84°C (176 to 183°F).",
      "Measure the valve opening temperature of the thermostat. Standard value: 80 to 84°C (176 to 183°F)",
    ],
    // The quote has "assembly" between the part and the qualifier.
    [
      `The fuel injector standard resistance is 11.6 to 12.4 ${OMEGA} at 20°C (68°F).`,
      `Fuel injector assembly Standard resistance 11.6 to 12.4 ${OMEGA} at 20°C (68°F)`,
    ],
    // The qualifier leads the part in the claim and trails it in the quote.
    [
      `The standard fuel injector resistance is 11.6 to 12.4 ${OMEGA} at 20°C (68°F).`,
      `Fuel injector assembly Standard resistance 11.6 to 12.4 ${OMEGA} at 20°C (68°F)`,
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifySingleClaim(claim, quote);

    assert.deepEqual(result.rejected, [], claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("a correct claim adding the generic word 'system' is verified", () => {
  // Live, 3 of 11 fuel-pressure observations: the model echoed the question's
  // "fuel system pressure", and the quote says "fuel pressure". "System" names
  // no component, so its absence from the quote is not a different part.
  const result = verifySingleClaim(
    "The standard fuel system pressure is 304 to 343 kPa (3.1 to 3.5 kgf/cm2, 44.1 to 49.7 psi).",
    "Fuel pressure Standard fuel pressure 304 to 343 kPa (3.1 to 3.5 kgf*cm2, 44.1 to 49.7 psi)"
  );

  assert.deepEqual(result.rejected, []);
  assert.equal(result.documentSupported.length, 1);
});

test("a correct claim adding the procedure word 'installation' is verified", () => {
  // Live, 2 claims in the same run: the quote says "Install the water drain
  // cock", the claim says "water drain cock installation torque". The word
  // names the step, not the part.
  const result = verifySingleClaim(
    "The water drain cock installation torque is 20 Nm (204 kgf-cm, 15 ft-lbf).",
    "Install the water drain cock as shown in the illustration. Torque : 20 Nm (204 kgf-cm, 15 ft-lbf)"
  );

  assert.deepEqual(result.rejected, []);
  assert.equal(result.documentSupported.length, 1);
});

// The relaxations above must not become a general "all the words are in there
// somewhere" rule. Each case below is a WRONG part whose words all occur in the
// quote. Measured on 2026-09-27: set membership over the quote or a clause, and
// an ordered subsequence, each accept several of these; the current contiguous
// rule rejects every one, and must keep doing so.
test("the word-order relaxation still rejects a different part built from the quote's words", () => {
  const cases = [
    // Flattened table rows: the values are the only thing between two labels.
    ["The front brake pad thickness is 1.0 mm.", "Front brake disc thickness 25.0 mm Rear brake pad thickness 1.0 mm"],
    [
      "The rear engine mounting insulator bolt torque is 52 Nm.",
      "Front engine mounting insulator bolt 52 530 38 Rear engine mounting bracket bolt 87 887 64",
    ],
    [
      `The left front wheel speed sensor resistance is 1.2 k${OMEGA}.`,
      `Right front wheel speed sensor 1.2 k${OMEGA} Left rear wheel speed sensor 1.4 k${OMEGA}`,
    ],
    // One label naming two sides.
    ["The front brake pad thickness is 1.0 mm.", "Rear brake pad and front disc minimum thickness: 1.0 mm"],
    // The claim names a shorter part than the quote: "EGR valve" is not the
    // valve of the EGR cooler bypass, and "drive shaft nut" is not the drive
    // shaft bearing lock nut.
    [
      "The EGR valve opening temperature is 95°C.",
      "Measure the valve opening temperature of the EGR cooler bypass. Standard value: 95°C",
    ],
    ["The drive shaft nut torque is 216 Nm.", "Drive shaft bearing lock nut 216 N*m"],
    // "standard" may move, but it must still be there: a minimum is not a standard.
    ["The standard brake disc thickness is 10.0 mm.", "Brake disc minimum thickness: 10.0 mm"],
    // ...and it must be there in the SAME row. In a flattened table the brake
    // pad's "standard" is not the brake disc's; 10.0 mm is the disc minimum.
    [
      "The standard brake disc thickness is 10.0 mm.",
      "Brake pad standard thickness 12.0 mm Brake disc minimum thickness 10.0 mm",
    ],
    // "system" is optional, but the system it names is not.
    ["The cooling system pressure is 304 kPa.", "Fuel pressure: 304 kPa"],
    ["The system pressure is 304 kPa.", "Fuel pressure: 304 kPa"],
  ];

  for (const [claim, quote] of cases) {
    const subject = checkClaimSubject(claim, quote);

    assert.equal(subject.checked, true, `no subject was parsed: ${claim}`);
    assert.equal(subject.grounded, false, `${claim} was accepted against: ${quote}`);
  }
});

test("the letter A gets the same word-order reading as any other letter", () => {
  // The phrase readings were built from lowercased words, where a letter A is
  // indistinguishable from the article: it was dropped from every reading, and
  // "the bolt A of" stopped the search for the owned phrase as if it were "a".
  // So "Bolt B" could be read across "of" and "Bolt A" never could.
  const shapes = [
    [
      (letter) => `The water pump Bolt ${letter} torque is 26 N·m.`,
      (letter) => `Tighten the bolt ${letter} of the water pump. Torque: 26 N·m`,
    ],
    [
      (letter) => `The sensor ${letter} resistance is 2.4 k${OMEGA}.`,
      (letter) => `Resistance of sensor ${letter}: 2.4 k${OMEGA}`,
    ],
  ];

  for (const [claim, quote] of shapes) {
    for (const letter of ["A", "B"]) {
      const result = verifySingleClaim(claim(letter), quote(letter));

      assert.deepEqual(result.rejected, [], `${claim(letter)} <= ${quote(letter)}`);
      assert.equal(result.documentSupported.length, 1, claim(letter));
    }

    // Still the letter that was quoted, in either direction.
    for (const [claimed, quoted] of [["A", "B"], ["B", "A"]]) {
      const result = verifySingleClaim(claim(claimed), quote(quoted));

      assert.equal(result.documentSupported.length, 0, `${claim(claimed)} <= ${quote(quoted)}`);
      assert.equal(result.rejected[0].reason, "subject_mismatch");
    }
  }
});

// ---- Quote length (1A-11) ----

test("a claim with no specification needs a quote of at least three words", () => {
  const page = "Inspect the gasket. If it is OK, continue. Do not reuse a damaged gasket.";

  for (const quote of ["OK", "If it", "the gasket."]) {
    const result = verifyEvidence(
      payload({
        documentSupported: [{ claim: "Yes, it is OK to reuse the gasket.", sourceId: "S1", evidenceQuote: quote }],
      }),
      [chunk({ chunkText: page })]
    );

    assert.equal(result.documentSupported.length, 0, quote);
    assert.equal(result.rejected[0].reason, "quote_too_short", quote);
    assert.equal(deriveEvidenceStatus(result), "not_found", quote);
  }

  // Three words are enough, and a claim WITH a specification is anchored by the
  // numeric check, so its figure alone may be the quote.
  for (const [claim, quote] of [
    ["Do not reuse a damaged gasket.", "Do not reuse a damaged gasket"],
    ["Inspect the gasket first.", "Inspect the gasket"],
    ["Use 37 Nm.", "37 Nm"],
  ]) {
    const result = verifySingleClaim(claim, quote);

    assert.deepEqual(result.rejected, [], claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

// ---- The vocabulary boundary (1A-04): a figure nothing can read fails closed ----

test("a figure in a unit the detector does not know must be printed in its quote", () => {
  const airbag = "Wait at least 90 seconds after disconnecting the cable from the negative battery terminal";

  for (const [claim, quote, grounded] of [
    ["Wait 30 seconds after disconnecting the battery.", airbag, false],
    ["Wait 90 seconds after disconnecting the battery.", airbag, true],
    ["Remove the 6 bolts.", "Remove the 4 bolts and the cover", false],
    ["Remove the 4 bolts.", "Remove the 4 bolts and the cover", true],
    // A step number the quote does not print is a figure like any other.
    ["Step 3: remove the drain plug.", "Remove the drain plug", false],
    ["Repeat for cylinders 1 and 4.", "Repeat for the No. 1 and No. 4 cylinders", true],
    ["The sensor reads -5.", "Sensor output 5", false],
    ["The thread is M10 x 1.25.", "Use an M10 bolt", false],
  ]) {
    assert.equal(checkUnrecognizedFigures(claim, quote).grounded, grounded, claim);
  }

  // Names are not figures: codes, pins, ordinals, part numbers, model years.
  for (const claim of [
    "On 2009 models the 2ZR-FE engine uses spark plug 90919-01253.",
    "Check terminals B9-1 and B9-2 of connector A51 for code P0420.",
    "Tighten in the 1st and 2nd passes.",
    "Recharge with HFC-134a on 4WD and 2009-2013 models.",
  ]) {
    assert.deepEqual(checkUnrecognizedFigures(claim, "Inspect the part."), { grounded: true, unsupported: [] }, claim);
  }

  // A recognized specification is the numeric check's business, not this one's.
  assert.equal(checkUnrecognizedFigures("Torque the bolt to 54 N*m.", "Torque 37 N*m").grounded, true);
  assert.equal(checkUnrecognizedFigures("Use 0W-20 oil.", "Use 5W-30 oil").grounded, true);
});

test("an unreadable figure rejects the claim and is not reprinted in its gap", () => {
  const result = verifySingleClaim(
    "Wait 30 seconds after disconnecting the battery.",
    "Wait at least 90 seconds after disconnecting the cable from the negative battery terminal"
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "unrecognized_figure");
  assert.deepEqual(result.rejected[0].unsupported, ["30"]);
  assert.equal(deriveEvidenceStatus(result), "not_found");
  assert.doesNotMatch(result.gaps.join(" "), /30/);
  assert.match(result.gaps[0], /Wait \[unverified value\] seconds/);
});

test("a claim rejected for its source or quote never reprints an unreadable figure", () => {
  // Found by the Stage 2 live eval: the reject-unrecognized-figure probe was
  // rejected one step early, as quote_not_in_source, and that gap printed
  // "999999 drain cycles" in full because only specifications were redacted.
  const claim = "Replace the drain plug gasket every 999999 drain cycles.";

  for (const [sourceId, quote, reason] of [
    ["S9", "Clean and install the oil drain plug with a new gasket.", "unknown_source"],
    ["S1", "A sentence that is not on the page at all.", "quote_not_in_source"],
  ]) {
    const result = verifyEvidence(payload({ documentSupported: [{ claim, sourceId, evidenceQuote: quote }] }), [
      chunk(),
    ]);

    assert.equal(result.rejected[0].reason, reason);
    assert.doesNotMatch(result.gaps.join(" "), /999999/, reason);
    assert.match(result.gaps[0], /every \[unverified value\] drain cycles/, reason);
  }

  // A figure the cited quote really prints may stay; a name always stays.
  const result = verifySingleClaim(
    "On the 2009 model, torque the 4 drain plug bolts to 54 N*m.",
    "On the 2009 model, torque the 4 drain plug bolts to 37 N*m."
  );

  assert.equal(result.rejected[0].reason, "numeric_anomaly");
  assert.match(result.gaps[0], /2009 model, torque the 4 drain plug bolts to \[unverified value\]/);
});

test("an ungrounded torque value in general guidance surfaces as a gap, not text", () => {
  // The rule applies across ALL channels: an honest label does not license an
  // unsupported specification.
  const result = verifyEvidence(
    payload({ generalGuidance: ["Most drain plugs torque to around 30 Nm."] }),
    [chunk()]
  );

  assert.deepEqual(result.generalGuidance, []);
  assert.equal(result.rejected[0].reason, "unsourced_specification");
  assert.match(result.gaps[0], /Removed unsourced specification/);
  assert.doesNotMatch(result.gaps[0], /30 Nm/);
  assert.match(result.gaps[0], /\[unverified value\]/);
});

test("an unsupported specification supplied in a gap is redacted before rendering", () => {
  const result = verifyEvidence(
    payload({ gaps: ["The oil filter cap torque is 54 Nm."] }),
    [chunk()]
  );

  assert.equal(result.rejected[0].reason, "unsourced_gap_specification");
  assert.doesNotMatch(result.gaps.join(" "), /54 Nm/);
  assert.match(result.gaps.join(" "), /\[unverified value\]/);
});

test("non-numeric general guidance is kept", () => {
  const result = verifyEvidence(
    payload({ generalGuidance: ["Let the engine cool before draining the oil."] }),
    [chunk()]
  );

  assert.equal(result.generalGuidance.length, 1);
  assert.equal(result.rejected.length, 0);
});

test("general guidance with only structural numbers is kept", () => {
  const result = verifyEvidence(
    payload({ generalGuidance: ["Work through the 4 bolts in a criss-cross pattern."] }),
    [chunk()]
  );

  assert.equal(result.generalGuidance.length, 1);
});

// ---- Reply size (1A-14) ----

test("claims past the 40th are counted, and the answer can no longer read as answered", () => {
  const quote = "Clean and install the oil drain plug with a new gasket. Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)";
  const claims = (count) =>
    Array.from({ length: count }, () => ({
      claim: "The oil drain plug torque is 37 Nm.",
      sourceId: "S1",
      evidenceQuote: quote,
    }));

  const exactlyForty = validateEvidencePayload(payload({ documentSupported: claims(40) }));

  assert.equal(exactlyForty.value.droppedClaimCount, 0);
  assert.equal(deriveEvidenceStatus(verifyEvidence(exactlyForty.value, [chunk()])), "answered");

  const fortyTwo = validateEvidencePayload(payload({ documentSupported: claims(42) }));
  const verified = verifyEvidence(fortyTwo.value, [chunk()]);

  assert.equal(fortyTwo.value.documentSupported.length, 40);
  assert.equal(fortyTwo.value.droppedClaimCount, 2);
  assert.equal(verified.documentSupported.length, 40);
  assert.equal(deriveEvidenceStatus(verified), "partial");
  assert.match(verified.gaps.join(" "), /2 more claims were not checked/);
});

// ---- Printed figures (owner decision D1: show the manual's figure) ----
//
// Every quote here is a short synthetic line, not text from a real manual.

/** Verify one claim against a chunk holding exactly its quote. */
function verifyOne(claim, quote) {
  return verifyEvidence(
    payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
    [chunk({ chunkText: quote })]
  );
}

test("a verified figure carries the quote's own printing of it, not the claim's", () => {
  const hubNut = "Hub nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf)";
  const cases = [
    // A respelled unit: the claim says ft-lbs, the quote prints ft.*lbf.
    ["Tighten the hub nut to 76 ft-lbs.", hubNut, ["76 ft.*lbf"]],
    // A thousands separator the claim left out.
    ["Tighten the hub nut to 1050 kgf*cm.", hubNut, ["1,050 kgf*cm"]],
    ["The fast idle speed is 1500 rpm.", "Fast idle speed 1,500 rpm", ["1,500 rpm"]],
    // Electrical units respelled, and a trailing zero the quote does not print.
    ["The battery voltage is 12.6 volts.", "Battery voltage 12.6 V", ["12.6 V"]],
    [
      `The heater resistance is 12.40 ${OMEGA}.`,
      `Heater resistance 12.4 ${OMEGA}`,
      [`12.4 ${OMEGA}`],
    ],
    // Two figures, in the order the claim states them.
    ["The hub nut torque is 103 N·m (76 ft-lbf).", hubNut, ["103 N*m", "76 ft.*lbf"]],
    ["Use 5W-30 oil.", "Recommended oil grade SAE 5W-30", ["5W-30"]],
    // A claim spelling "liters" shows the bare litre symbol the quote prints
    // (a volume claim, so that symbol counts), and nothing from the engine
    // designation beside it.
    [
      "The engine oil capacity is 4.2 liters.",
      "L4 1.8L 2ZR-FE engine oil capacity 4.2 L",
      ["4.2 L"],
    ],
  ];

  for (const [claim, quote, printedFigures] of cases) {
    const result = verifyOne(claim, quote);

    assert.equal(result.rejected.length, 0, `${claim}: ${JSON.stringify(result.rejected)}`);
    assert.deepEqual(result.documentSupported[0].printedFigures, printedFigures, claim);
  }
});

test("a viscosity grade must equal a grade the quote prints, never sit inside one", () => {
  // "0W-30" is a substring of "10W-30": a different oil, and once a false pass.
  const cases = [
    ["The recommended engine oil grade is 0W-30.", "Recommended engine oil grade SAE 10W-30"],
    ["The recommended engine oil grade is 0W-20.", "Recommended engine oil grade SAE 10W-20"],
    ["The recommended engine oil grade is 5W-30.", "Recommended engine oil grade SAE 15W-30"],
    ["The recommended engine oil grade is 5W-3.", "Recommended engine oil grade SAE 5W-30"],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyOne(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "numeric_anomaly", claim);
  }
});

test("a viscosity grade matches across case, spacing, hyphen, and en dash", () => {
  // The separator is typesetting, not a different grade: a PDF may print a
  // hyphen, an en dash, a space, or nothing between the two numbers.
  const cases = [
    ["Use 5W-30 oil.", "Recommended oil grade SAE 5W-30", ["5W-30"]],
    ["Use 5W-30 oil.", "Recommended oil grade SAE 5W30", ["5W30"]],
    ["Use 5W30 oil.", "Recommended oil grade SAE 5W-30", ["5W-30"]],
    ["Use 5W-30 oil.", "Recommended oil grade SAE 5 W-30", ["5 W-30"]],
    ["Use 5w-30 oil.", "Recommended oil grade SAE 5W-30", ["5W-30"]],
    ["Use 5W-30 oil.", "Recommended oil grade SAE 5W–30", ["5W–30"]],
    ["Use 5W–30 oil.", "Recommended oil grade SAE 5W-30", ["5W-30"]],
    // The printed grade is the one the claim equals, not the first in the quote.
    ["Use 10W-30 oil.", "Recommended oil grade SAE 0W-20 or 10W-30", ["10W-30"]],
  ];

  for (const [claim, quote, printedFigures] of cases) {
    const result = verifyOne(claim, quote);

    assert.equal(result.rejected.length, 0, `${claim} / ${quote}: ${JSON.stringify(result.rejected)}`);
    assert.deepEqual(result.documentSupported[0].printedFigures, printedFigures, claim);
  }
});

test("a figure printed as part of a range shows the whole printed range", () => {
  const thermostat = "Thermostat opening temperature 80 to 84 °C";
  const cases = [
    // Both ends match the one printed range, so it is listed once.
    ["The thermostat opening temperature is 80 to 84 °C.", thermostat, ["80 to 84 °C"]],
    // A claim stating one end shows the range it came from, so the owner sees
    // the manual printed a range rather than the single number claimed.
    ["The thermostat opening temperature is 80 °C.", thermostat, ["80 to 84 °C"]],
    ["The charging voltage is 9 to 14 V.", "Charging voltage: 9-14V", ["9-14V"]],
  ];

  for (const [claim, quote, printedFigures] of cases) {
    const result = verifyOne(claim, quote);

    assert.equal(result.rejected.length, 0, `${claim}: ${JSON.stringify(result.rejected)}`);
    assert.deepEqual(result.documentSupported[0].printedFigures, printedFigures, claim);
  }
});

test("a figure whose unit is printed only in a column header shows the bare printed number", () => {
  const result = verifyOne("The mounting bolt torque is 37 N*m.", "Torque (N*m): mounting bolt 37");

  assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
  assert.deepEqual(result.documentSupported[0].printedFigures, ["37"]);
});

test("a claim stating no specification carries an empty printedFigures list", () => {
  const result = verifyOne(
    "Replace the drain plug gasket with a new one.",
    "Replace the drain plug gasket with a new one."
  );

  assert.equal(result.documentSupported.length, 1);
  assert.deepEqual(result.documentSupported[0].printedFigures, []);
});

test("every printed figure is verbatim text from its own quote", () => {
  const quotes = [
    "Hub nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf)",
    "Thermostat opening temperature 80 to 84 °C",
    "Torque (N*m): mounting bolt 37",
  ];
  const claims = [
    "The hub nut torque is 103 N·m (1050 kgf-cm, 76 ft-lbs).",
    "The thermostat opening temperature is 84 °C.",
    "The mounting bolt torque is 37 Nm.",
  ];

  claims.forEach((claim, index) => {
    const [item] = verifyOne(claim, quotes[index]).documentSupported;

    assert.ok(item, claim);
    assert.ok(item.printedFigures.length > 0, claim);

    for (const figure of item.printedFigures) {
      assert.ok(quotes[index].includes(figure), `${figure} is not in: ${quotes[index]}`);
    }
  });
});

// ---- Derived status ----

test("status is derived from what actually verified", () => {
  assert.equal(deriveEvidenceStatus({ documentSupported: [], gaps: [] }), "not_found");
  assert.equal(deriveEvidenceStatus({ documentSupported: [], gaps: ["x"] }), "not_found");
  assert.equal(deriveEvidenceStatus({ documentSupported: [{}], gaps: [] }), "answered");
  assert.equal(deriveEvidenceStatus({ documentSupported: [{}], gaps: ["x"] }), "partial");
});

// ---- Rendering ----

test("the rendered answer keeps the two channels visibly distinct", () => {
  const text = renderEvidenceAnswer({
    documentSupported: [
      { claim: "Torque is 37 Nm.", documentTitle: "Oil Manual", pageNumber: 1 },
    ],
    generalGuidance: ["Let the engine cool."],
    gaps: ["No filter part number."],
  });

  assert.match(text, /Torque is 37 Nm\. \[Oil Manual, page 1\]/);
  assert.match(text, /General guidance — not from your documents/);
  assert.match(text, /Not covered by your documents/);
});

// ---- Rejection metadata ----
//
// The declared enums are what the response contract and the metrics sanitizer
// are built from. If verifyEvidence ever emits a reason or channel that is not
// declared, the sanitizer drops the entry and the telemetry silently loses a
// rejection — so drive every path and check the declarations cover them.

/** One payload that trips every rejection path at once. */
function everyRejection() {
  return verifyEvidence(
    payload({
      documentSupported: [
        // unknown_source
        { claim: "a", sourceId: "S9", evidenceQuote: "Torque : 37 Nm" },
        // quote_not_in_source
        { claim: "b", sourceId: "S1", evidenceQuote: "A sentence not on the page." },
        // numeric_anomaly
        {
          claim: "The oil drain plug torque is 54 Nm.",
          sourceId: "S1",
          evidenceQuote: "Torque : 37 Nm",
        },
        // subject_mismatch — a genuinely verbatim quote carrying the same
        // value, so it clears the source, quote, and numeric checks and can
        // only fail on the part name.
        {
          claim: "Torque the oil filter cap to 37 Nm.",
          sourceId: "S1",
          evidenceQuote: "the oil drain plug with a new gasket. Torque : 37 Nm",
        },
        // quote_too_short -- a real one-word quote under a claim with no spec
        { claim: "Reuse the old gasket.", sourceId: "S1", evidenceQuote: "gasket" },
        // unrecognized_figure -- a figure in no detected unit, not printed
        {
          claim: "Replace the drain plug gasket every 3 oil changes.",
          sourceId: "S1",
          evidenceQuote: "Clean and install the oil drain plug with a new gasket.",
        },
        // row_mismatch -- the part and the figure are both in the quote, but
        // the figure is printed in another part's row.
        {
          claim: "The drain plug torque is 25 N*m.",
          sourceId: "S2",
          evidenceQuote: "Drain plug 40 N*m Filter cap 25 N*m",
        },
        // wrong_variant -- every earlier check passes, but the manual prints
        // the figure for another engine than the owner's (N5 P3).
        {
          claim: "The oil drain plug torque is 40 N*m.",
          sourceId: "S3",
          evidenceQuote: "2AZ-FE engine: oil drain plug 40 N*m",
        },
        // variant_unresolved -- the claim names an engine the cited text
        // never scopes the figure to.
        {
          claim: "For the 2ZR-FE, the drain plug torque is 40 N*m.",
          sourceId: "S2",
          evidenceQuote: "Drain plug 40 N*m",
        },
      ],
      // unsourced_specification
      generalGuidance: ["Tighten it to about 40 Nm."],
      // unsourced_gap_specification
      gaps: ["The manual does not give the 12 Nm sensor torque."],
    }),
    [
      chunk(),
      chunk({ chunkText: "Drain plug 40 N*m Filter cap 25 N*m" }),
      chunk({ chunkText: "2AZ-FE engine: oil drain plug 40 N*m" }),
    ],
    { applicabilityProfile: { ...EMPTY_APPLICABILITY_PROFILE, engineCode: "2ZR-FE" } }
  );
}

test("every rejection reason the verifier can emit is declared", () => {
  const emitted = new Set(everyRejection().rejected.map((entry) => entry.reason));

  assert.equal(emitted.size, ASK_REJECTION_REASONS.length, "not every path was exercised");

  for (const reason of emitted) {
    assert.ok(ASK_REJECTION_REASONS.includes(reason), `undeclared reason: ${reason}`);
  }
});

test("every rejection carries a declared channel and its index in that channel", () => {
  const rejected = everyRejection().rejected;

  for (const entry of rejected) {
    assert.ok(
      ASK_REJECTION_CHANNELS.includes(entry.channel),
      `undeclared channel: ${entry.channel}`
    );
    assert.ok(Number.isInteger(entry.itemIndex) && entry.itemIndex >= 0, "bad itemIndex");
  }

  const byReason = new Map(rejected.map((entry) => [entry.reason, entry]));

  // The index must point back into the model's ORIGINAL channel array, so a
  // reader can line a rejection up against the reply that produced it.
  assert.equal(byReason.get("unknown_source").channel, "documentSupported");
  assert.equal(byReason.get("unknown_source").itemIndex, 0);
  assert.equal(byReason.get("subject_mismatch").itemIndex, 3);
  assert.equal(byReason.get("unsourced_specification").channel, "generalGuidance");
  assert.equal(byReason.get("unsourced_specification").itemIndex, 0);
  assert.equal(byReason.get("unsourced_gap_specification").channel, "gaps");
  assert.equal(byReason.get("unsourced_gap_specification").itemIndex, 0);
});

test("a document-channel rejection reports the source label the model named", () => {
  const byReason = new Map(everyRejection().rejected.map((entry) => [entry.reason, entry]));

  // Including the label that did not resolve — that is the diagnostic value.
  assert.equal(byReason.get("unknown_source").sourceId, "S9");
  assert.equal(byReason.get("numeric_anomaly").sourceId, "S1");
  // Guidance and gaps are not sourced, so there is no label to report.
  assert.equal(byReason.get("unsourced_specification").sourceId, null);
  assert.equal(byReason.get("unsourced_gap_specification").sourceId, null);
});

test("the detailed rejection fields stay available for server-side diagnosis", () => {
  // These are what the metrics sanitizer must strip. Their continued presence
  // here is the reason the sanitizer exists, so assert they are still produced.
  const byReason = new Map(everyRejection().rejected.map((entry) => [entry.reason, entry]));

  assert.match(byReason.get("numeric_anomaly").claim, /54 Nm/);
  assert.ok(byReason.get("numeric_anomaly").unsupported.some((raw) => raw.includes("54")));
  assert.equal(byReason.get("subject_mismatch").subject, "oil filter cap");
});

// ---- Letter designators ----
//
// Manuals name parts by letter: "Bolt A", "Connector C", Speed Sensor "A". The
// subject parser ignores the article "a", and it used to drop the letter A along
// with it, so a claim about Bolt A was checked as a claim about "bolt" and a
// quote about Bolt B certified it. B through H were never dropped: only A was.

test("a claim about Bolt A is not certified by the quote for Bolt B", () => {
  // From a real V-ribbed belt page, where Bolt A is 19 N*m and Bolt B is 43 N*m.
  // Stating Bolt B's value for Bolt A passed as "bolt".
  const quote = "Torque: Bolt B: 43 N*m (438 kgf*cm, 32 ft*lbf)";
  const result = verifyEvidence(
    payload({
      documentSupported: [
        { claim: "The Bolt A torque is 43 N·m.", sourceId: "S1", evidenceQuote: quote },
      ],
    }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "subject_mismatch");
  assert.equal(result.rejected[0].subject, "bolt a");
});

test("a lettered part is not certified by a quote naming another letter", () => {
  const cases = [
    // The cooling specifications table: water pump Bolt A is 26 N*m, Bolt B 24.
    [
      "The water pump Bolt A torque is 24 N·m (245 kgf·cm, 18 ft·lbf).",
      "Water pump Bolt B torque 24 N·m (245 kgf·cm, 18 ft·lbf)",
    ],
    // The letter has to END the parsed subject to have been lost: "Connector A
    // terminal 1" against "Connector C terminal 1" was already rejected, because
    // the quote's "c" breaks the run.
    [
      `The Connector A resistance is 10 k${OMEGA} or higher.`,
      `Connector C resistance 10 k${OMEGA} or higher`,
    ],
    // Diagnostic trouble code names print the letter in quotation marks.
    [
      'The Vehicle Speed Sensor "A" voltage is 4.5 V.',
      'Vehicle Speed Sensor "B" voltage 4.5 V',
    ],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "subject_mismatch", claim);
  }
});

test("a lettered part is still certified by a quote naming the same letter", () => {
  const cases = [
    ["The Bolt A torque is 19 N·m.", "Torque: Bolt A: 19 N*m (190 kgf*cm, 14 ft*lbf)"],
    ["The Bolt B torque is 43 N·m.", "Torque: Bolt B: 43 N*m (438 kgf*cm, 32 ft*lbf)"],
    [
      "The water pump Bolt A torque is 26 N·m (260 kgf·cm, 18 ft·lbf).",
      "Water pump Bolt A torque 26 N·m (260 kgf·cm, 18 ft·lbf)",
    ],
    [
      `The Connector A resistance is 10 k${OMEGA} or higher.`,
      `Connector A resistance 10 k${OMEGA} or higher`,
    ],
    // Quotation marks or brackets around the letter do not change which part it is.
    ['The Vehicle Speed Sensor "A" voltage is 4.5 V.', "Vehicle Speed Sensor (A) voltage 4.5 V"],
  ];

  for (const [claim, quote] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("the article a is still never part of the subject", () => {
  // Only a capital A standing alone right after another word is read as a
  // letter. The article -- lowercase mid-sentence, capitalized at the start --
  // is ignored exactly as before, on both the claim and the quote side, so a
  // paraphrase that adds or drops it is not rejected over it.
  const cases = [
    ["Tighten a bolt to 24 N·m.", "Tighten the bolt. Torque : 24 N·m", "bolt"],
    ["A new drain plug torque is 37 Nm.", "Install a new drain plug. Torque : 37 Nm", "new drain plug"],
    [
      "Torque the oil drain plug using a new gasket to 37 Nm.",
      "Install the oil drain plug using new gasket. Torque : 37 Nm",
      "oil drain plug using new gasket",
    ],
    [
      "Torque the oil drain plug using new gasket to 37 Nm.",
      "Install the oil drain plug using a new gasket. Torque : 37 Nm",
      "oil drain plug using new gasket",
    ],
  ];

  for (const [claim, quote, subject] of cases) {
    const result = verifyEvidence(
      payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
      [chunk({ chunkText: quote })]
    );

    assert.equal(checkClaimSubject(claim, quote).subject, subject, claim);
    assert.equal(result.rejected.length, 0, claim);
    assert.equal(result.documentSupported.length, 1, claim);
  }
});

test("the A of an acronym such as A/F is not read as a letter", () => {
  // "A/F" (air-fuel) and "A/C" split into pieces, and their A was dropped as the
  // article. It still is: only an A standing alone as a word is a letter, so
  // these subjects are unchanged.
  const quote = `A/F sensor heater resistance 1.8 ${OMEGA}`;
  const claim = `The A/F sensor heater resistance is 1.8 ${OMEGA}.`;

  assert.equal(checkClaimSubject(claim, quote).subject, "f sensor heater");
  assert.equal(checkClaimSubject(claim, quote).grounded, true);
});

test('"this" is ignored like the other determiners', () => {
  // "this" was on the ignore list but never matched it: the plural rule had
  // already shortened it to "thi", so "this bolt" demanded a word "thi".
  const claim = "Tighten this bolt to 24 N·m.";
  const quote = "Tighten the bolt. Torque : 24 N·m";
  const result = verifyEvidence(
    payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
    [chunk({ chunkText: quote })]
  );

  assert.equal(checkClaimSubject(claim, quote).subject, "bolt");
  assert.equal(result.rejected.length, 0);
  assert.equal(result.documentSupported.length, 1);
});

// ---- Row-aware verification (S1) and the "lmp." Imperial spelling (F3) ----
//
// Every table below is INVENTED text shaped like the flattened ALLDATA tables
// these checks exist for. The repository is public, so no fixture here may be
// copied from a manual.

/** The verdict on one claim citing one quote: "accepted" or the rejection reason. */
function verdictOf(claim, quote) {
  const result = verifyEvidence(
    payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
    [chunk({ chunkText: quote })]
  );

  return result.documentSupported.length ? "accepted" : result.rejected[0].reason;
}

/** The rejection detail on one claim citing one quote. */
function rowDetailOf(claim, quote) {
  return verifyEvidence(
    payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
    [chunk({ chunkText: quote })]
  ).rejected[0]?.detail;
}

// Two capacity rows under one header, the shape a model quotes whole.
const OIL_ROWS =
  "Engine oil capacity Item Specified Oil change with filter 4.5 liters (4.8 US qts, 4.0 Imp. qts) " +
  "Oil change without filter 4.1 liters (4.3 US qts, 3.6 Imp. qts)";
const OIL_ROWS_REVERSED =
  "Engine oil capacity Item Specified Oil change without filter 4.1 liters (4.3 US qts, 3.6 Imp. qts) " +
  "Oil change with filter 4.5 liters (4.8 US qts, 4.0 Imp. qts)";
// The diagnosed false pass, in invented words: a grade row names "engine oil",
// then two capacity rows follow. The part is in the quote, the wrong row's
// figure is in the quote, and before S1 the claim pairing them verified.
const GRADE_THEN_OIL_ROWS =
  "Recommended grade synthetic blend engine oil 0W-16 5W-16 Fill amounts Specified " +
  "Oil change with filter 4.5 liters (4.8 US qts, 4.0 lmp. qts) Oil change without filter 4.1 liters";
const TORQUE_ROWS =
  "Part Tightened N*m kgf*cm ft.*lbf Widget bracket x Block 21 214 16 " +
  "Gadget cover x Head 10 102 7 Sprocket x Shaft 54 551 40";
const SUB_ROWS = "Chain damper bolt torque With SST 25 N*m Without SST 30 N*m";

test("S1: the correct oil-capacity row is accepted from a quote holding both rows", () => {
  // Named with the row's own words, or with the shared header and the row's
  // condition -- both name the row that prints the figure.
  assert.equal(
    verdictOf("The oil change with filter capacity is 4.5 liters (4.8 US quarts).", OIL_ROWS),
    "accepted"
  );
  assert.equal(verdictOf("The engine oil capacity with a filter change is 4.5 liters.", OIL_ROWS), "accepted");
  assert.equal(
    verdictOf("The engine oil capacity without a filter change is 4.1 liters.", OIL_ROWS),
    "accepted"
  );
  assert.equal(
    verdictOf("The engine oil capacity without a filter change is 4.1 liters.", OIL_ROWS_REVERSED),
    "accepted"
  );
});

test("S1: the wrong oil-capacity row is rejected even when the quote holds both rows", () => {
  for (const quote of [OIL_ROWS, OIL_ROWS_REVERSED]) {
    // The other row's figure under this row's condition.
    assert.equal(
      verdictOf("The engine oil capacity with a filter change is 4.1 liters.", quote),
      "row_mismatch",
      quote
    );
    assert.equal(
      verdictOf("The engine oil capacity without a filter change is 4.5 liters.", quote),
      "row_mismatch",
      quote
    );
    // No condition at all, where the condition is what tells the rows apart.
    assert.equal(verdictOf("The engine oil capacity is 4.1 liters.", quote), "row_mismatch", quote);
  }

  assert.equal(
    verdictOf("The engine oil capacity with an oil filter change is 4.1 liters.", GRADE_THEN_OIL_ROWS),
    "row_mismatch"
  );

  // The figure is redacted from the gap like every other rejected figure.
  const result = verifyEvidence(
    payload({
      documentSupported: [
        {
          claim: "The engine oil capacity with a filter change is 4.1 liters.",
          sourceId: "S1",
          evidenceQuote: OIL_ROWS,
        },
      ],
    }),
    [chunk({ chunkText: OIL_ROWS })]
  );
  assert.doesNotMatch(result.gaps.join(" "), /4\.1/);
  assert.equal(
    rowDetailOf("The engine oil capacity with a filter change is 4.1 liters.", OIL_ROWS),
    "condition_mismatch"
  );
});

test("S1: one claim cannot take its figures from two rows", () => {
  const claim = "The sprocket x shaft torque is 54 N·m (7 ft·lbf).";

  assert.equal(verdictOf(claim, TORQUE_ROWS), "row_mismatch");
  assert.equal(rowDetailOf(claim, TORQUE_ROWS), "figures_split");
});

test("S1: shared header units still verify a row's bare numbers, and only that row's", () => {
  // The units are printed once, in the header; each row prints bare numbers.
  assert.equal(
    verdictOf("The gadget cover x head torque is 10 N·m (102 kgf·cm, 7 ft·lbf).", TORQUE_ROWS),
    "accepted"
  );
  assert.equal(verdictOf("The sprocket x shaft torque is 54 N·m.", TORQUE_ROWS), "accepted");
  // A real part and a real figure -- printed in the gadget cover's row.
  assert.equal(verdictOf("The widget bracket x block torque is 10 N·m.", TORQUE_ROWS), "row_mismatch");
  assert.equal(
    rowDetailOf("The widget bracket x block torque is 10 N·m.", TORQUE_ROWS),
    "subject_not_in_row"
  );
  // One row under its header is judged as before.
  assert.equal(
    verdictOf(
      "The gadget cover x head torque is 10 N·m.",
      "Part Tightened N*m kgf*cm ft.*lbf Gadget cover x Head 10 102 7"
    ),
    "accepted"
  );
});

test("S1: a part named in a shared header carries to its sub-rows, and the condition picks the row", () => {
  assert.equal(verdictOf("The chain damper bolt torque without SST is 30 N·m.", SUB_ROWS), "accepted");
  assert.equal(verdictOf("The chain damper bolt torque with SST is 25 N·m.", SUB_ROWS), "accepted");
  assert.equal(verdictOf("The chain damper bolt torque with SST is 30 N·m.", SUB_ROWS), "row_mismatch");
  assert.equal(verdictOf("The chain damper bolt torque is 30 N·m.", SUB_ROWS), "row_mismatch");
  // Without the sub-row's own words ("SST") the header cannot be carried to it.
  assert.equal(rowDetailOf("The chain damper bolt torque is 30 N·m.", SUB_ROWS), "subject_not_in_row");
});

test("S1: a designation tells rows apart like a condition", () => {
  const pulleys = "No. 1 idler pulley bolt 43 N*m No. 2 idler pulley bolt 52 N*m";

  assert.equal(verdictOf("The No. 2 idler pulley bolt torque is 52 N·m.", pulleys), "accepted");
  assert.equal(verdictOf("The No. 1 idler pulley bolt torque is 52 N·m.", pulleys), "row_mismatch");
});

test("S1: a shared header never carries over a row that names a different part", () => {
  assert.equal(
    verdictOf(
      "The engine oil capacity is 6.2 liters.",
      "Engine oil capacity: Oil change with filter 4.5 liters Coolant 6.2 liters"
    ),
    "row_mismatch"
  );
  // The first row's label is that row's part, not a header for the next one.
  assert.equal(verdictOf("The drain plug torque is 25 N*m.", "Drain plug 40 N*m Filter cap 25 N*m"), "row_mismatch");
  assert.equal(verdictOf("The filter cap torque is 25 N*m.", "Drain plug 40 N*m Filter cap 25 N*m"), "accepted");
});

test("S1: claims verified before from multi-row quotes still verify", () => {
  const brakes = "Front brake disc thickness 25.0 mm Rear brake pad thickness 1.0 mm";
  assert.equal(verdictOf("The front brake disc thickness is 25.0 mm.", brakes), "accepted");
  assert.equal(verdictOf("The rear brake pad thickness is 1.0 mm.", brakes), "accepted");

  const meters = "Standard current: 10 A or less Standard voltage: 13.2 to 14.8 V";
  assert.equal(verdictOf("The standard voltage is 13.2 to 14.8 V.", meters), "accepted");

  // Every spelling of one figure belongs to one row.
  assert.equal(verdictOf("The oil drain plug torque is 27 ft-lbf.", chunk().chunkText), "accepted");
  assert.equal(verdictOf("The oil drain plug torque is 37 Nm (27 ft-lbf).", chunk().chunkText), "accepted");
});

test("S1: a quote printing one row is judged exactly as before", () => {
  // A count and a step number are not values: without a unit header, a bare
  // number does not start a row.
  assert.equal(verdictOf("The bolt torque is 37 N·m.", "Install the 4 bolts. 2. Torque: 37 N*m"), "accepted");
  assert.equal(
    verdictOf(
      "The standard voltage is 13.2 to 14.8 V.",
      "Check the charging circuit. 1. Standard voltage: 13.2 to 14.8 V"
    ),
    "accepted"
  );
  // The figure's own sentence is one row however long the quote before it is.
  assert.equal(
    verdictOf(
      "The oil drain plug torque is 37 Nm.",
      "Remove the oil filler cap. Clean and install the oil drain plug with a new gasket. Torque : 37 Nm"
    ),
    "accepted"
  );
});

test("S1: a condition printed in another sentence's row is not the figure's condition", () => {
  // Deliberately fail-closed. The rpm row and the voltage row are separate
  // statements; a claim joining them asserts more than either row prints.
  // Two claims, one per row, each verify.
  const prose =
    "While holding the engine speed at 2000 rpm, read the meters. Standard voltage: 13.2 to 14.8 V";

  assert.equal(verdictOf("The standard voltage at 2000 rpm is 13.2 to 14.8 V.", prose), "row_mismatch");
  assert.equal(verdictOf("The standard voltage is 13.2 to 14.8 V.", prose), "accepted");
  assert.equal(
    verdictOf(
      "The meters are read while holding the engine speed at 2000 rpm.",
      "While holding the engine speed at 2000 rpm, read the meters."
    ),
    "accepted"
  );
});

test('F3: the OCR spelling "lmp." reads as the Imperial unit, never as the US one', () => {
  assert.deepEqual(extractSpecNumbers("3.6 lmp. qts"), [{ value: 3.6, raw: "3.6 lmp. qts", unit: "lmp. qts" }]);

  const row = "Oil change without filter 4.1 liters (4.3 US qts, 3.6 lmp. qts)";
  assert.equal(verdictOf("The oil change without filter capacity is 3.6 Imperial quarts.", row), "accepted");
  assert.equal(verdictOf("The oil change without filter capacity is 3.6 Imp. qts.", row), "accepted");
  assert.equal(verdictOf("The oil change without filter capacity is 3.6 US quarts.", row), "numeric_anomaly");
  assert.equal(verdictOf("The oil change without filter capacity is 3.6 quarts.", row), "numeric_anomaly");
  // The US figure printed beside it is still the US quart.
  assert.equal(verdictOf("The oil change without filter capacity is 4.3 US quarts.", row), "accepted");
  assert.equal(
    verdictOf("The oil change without filter capacity is 4.3 Imperial quarts.", row),
    "numeric_anomaly"
  );

  // Narrow: only "lmp." with its period, and only before a volume unit.
  assert.deepEqual(extractSpecNumbers("3 lamps"), []);
  assert.equal(
    extractSpecNumbers("3.6 lmp qts").some((spec) => /lmp/i.test(spec.unit)),
    false
  );
  // A gap may not reprint it.
  assert.doesNotMatch(redactSpecNumbers("The 3.6 lmp. qts figure"), /3\.6/);
});

test("S1: only rows about the same part make a condition required", () => {
  // "No. 2" on a different part's row says nothing about this part's rows.
  const mixed = "No. 1 evaporator x Expansion valve 5.4 N*m No. 2 panel brace 8.0 N*m";
  assert.equal(verdictOf("The expansion valve torque is 5.4 N·m.", mixed), "accepted");

  // The same part in two designated rows: which one must be said.
  const pulleys = "No. 1 idler pulley bolt 43 N*m No. 2 idler pulley bolt 52 N*m";
  assert.equal(verdictOf("The idler pulley bolt torque is 52 N·m.", pulleys), "row_mismatch");
});

test("S1: a pedal-state condition picks its row", () => {
  const pedal = "Accelerator pedal sensor voltage Pedal released 0.5 to 1.1 V Pedal depressed 2.6 to 4.5 V";

  assert.equal(
    verdictOf("The accelerator pedal sensor voltage with the pedal released is 0.5 to 1.1 V.", pedal),
    "accepted"
  );
  assert.equal(
    verdictOf("The accelerator pedal sensor voltage with the pedal depressed is 2.6 to 4.5 V.", pedal),
    "accepted"
  );
  assert.equal(
    verdictOf("The accelerator pedal sensor voltage with the pedal depressed is 0.5 to 1.1 V.", pedal),
    "row_mismatch"
  );
  assert.equal(verdictOf("The accelerator pedal sensor voltage is 2.6 to 4.5 V.", pedal), "row_mismatch");
});

test("S1: a threshold printed after a value belongs to that value's row", () => {
  // "or more" ends the first row; read as the next row's label it once made the
  // second row look condition-free and the first row's threshold vanish.
  const thresholds = "Signal voltage Malfunction high 4.8 V or more Malfunction low 0.2 V or less";

  assert.equal(verdictOf("The signal voltage is 4.8 V or more.", thresholds), "accepted");
  assert.equal(verdictOf("The signal voltage is 4.8 V or less.", thresholds), "row_mismatch");
});

test("S1: a table's minimum does not pass as its standard value", () => {
  const disc = "Disc thickness Standard 25.0 mm Minimum 23.0 mm";

  assert.equal(verdictOf("The disc thickness is 25.0 mm.", disc), "accepted");
  assert.equal(verdictOf("The disc thickness minimum is 23.0 mm.", disc), "accepted");
  assert.equal(verdictOf("The disc thickness is 23.0 mm.", disc), "row_mismatch");
  assert.equal(rowDetailOf("The disc thickness is 23.0 mm.", disc), "condition_mismatch");
});

// ---- A figure stated without the unit its quote prints (unit_missing) ----
//
// Owner decision D1: a verified figure is the printed value IN THE SAME UNIT.
// A claim's bare "37" names no unit, so the specification check reads nothing
// from it, and the unrecognized-figure floor used to accept it because the
// quote prints a 37 -- with N*m. Found reviewing PR #183. All wording here is
// invented; none of it is manual text.

/** The rejection detail on one claim citing one quote, or null when accepted. */
function figureDetailOf(claim, quote) {
  const result = verifySingleClaim(claim, quote);

  return result.documentSupported.length ? null : result.rejected[0].detail ?? null;
}

test("a figure the quote prints only with a unit is rejected when the claim drops the unit", () => {
  for (const [claim, quote] of [
    // N·m, the case the PR #183 review found.
    ["The rear hub carrier nut torque is 37.", "Snug the rear hub carrier nut evenly, then bring it to 37 N·m"],
    // Nm, glued and spaced.
    ["Bring the heat shield screw to 21.", "Heat shield screw torque 21 Nm checked after the shield cools"],
    ["Bring the heat shield screw to 21.", "Heat shield screw torque 21Nm checked after the shield cools"],
    // A range: both ends lose their unit.
    ["The alternator output should read 13.2 to 14.8.", "With every lamp switched off the alternator output reads 13.2 to 14.8 V"],
    // A decimal.
    ["The pad lining service limit is 1.5.", "Pad lining service limit 1.5 mm measured at its thinnest edge"],
    // The same number printed twice, in two units, and never bare.
    ["The idler pulley bolt is 43.", "Idler pulley bolt 43 N·m and the pulley flange step 43 mm deep"],
    // A unit the detector does not know is no unit at all.
    ["The idler pulley bolt is 43 widgets.", "Idler pulley bolt 43 N·m and the pulley flange step 43 mm deep"],
  ]) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "unrecognized_figure", claim);
    assert.equal(result.rejected[0].detail, "unit_missing", claim);
    assert.equal(deriveEvidenceStatus(result), "not_found", claim);
    // The figure is not reprinted in its gap, and the gap says what is missing.
    assert.match(result.gaps[0], /leaves out the unit/, claim);
    assert.match(result.gaps[0], /\[unverified value\]/, claim);
  }

  // The same claims with the unit verify, and show the printed figure.
  const withUnit = verifySingleClaim(
    "The rear hub carrier nut torque is 37 N·m.",
    "Snug the rear hub carrier nut evenly, then bring it to 37 N·m"
  );
  assert.equal(withUnit.documentSupported.length, 1);
  assert.deepEqual(withUnit.documentSupported[0].printedFigures, ["37 N·m"]);

  // A number the quote ALSO prints bare is a count it really prints.
  assert.equal(
    figureDetailOf("Release the 4 retaining clips first.", "Release the 4 retaining clips beside the 4 mm locating pin"),
    null
  );
  // A number the quote never prints keeps its old detail-free rejection.
  const unprinted = verifySingleClaim("The idler pulley bolt is 44.", "Idler pulley bolt 43 N·m and the pulley flange step 43 mm deep");
  assert.equal(unprinted.rejected[0].reason, "unrecognized_figure");
  assert.equal(unprinted.rejected[0].detail, undefined);
});

test("identifier-shaped numbers keep their verdict when the quote prints that number with a unit", () => {
  for (const [claim, quote] of [
    // A code whose digits the quote prints as a pressure.
    ["The coolant gauge sets code P0171 when the sender fails.", "The coolant gauge sets code P0171 when the sender fails; cap rated 171 kPa"],
    // A pin and a connector.
    ["Probe terminal B9-1 on connector A51 for a signal.", "Probe terminal B9-1 on connector A51 for a signal, 1 V expected"],
    // An engine code and a model year.
    ["The 2009 2ZR-FE cover gasket is reused once.", "The 2009 2ZR-FE cover gasket is reused once and sealed with 2009 mm of bead"],
    // A part number.
    ["Order seal 90919-01253 for the cover.", "Order seal 90919-01253 for the cover, about 1253 mm long"],
    // An ordinal.
    ["Tighten on the 2nd pass only.", "Tighten on the 2nd pass only, to 2 N·m"],
    // A step number the quote prints bare as well as with a unit.
    ["In step 3 lift the cover away.", "Step 3 lift the cover away from its 3 mm guide pins"],
  ]) {
    assert.equal(figureDetailOf(claim, quote), null, claim);
  }
});

test("checkUnrecognizedFigures reports unit_missing only for a number printed solely with a unit", () => {
  assert.deepEqual(checkUnrecognizedFigures("Torque it to 37.", "Torque it to 37 N·m now"), {
    grounded: false,
    unsupported: [{ raw: "37", index: 13 }],
    detail: "unit_missing",
  });
  assert.deepEqual(checkUnrecognizedFigures("Torque it to 38.", "Torque it to 37 N·m now"), {
    grounded: false,
    unsupported: [{ raw: "38", index: 13 }],
  });
  assert.deepEqual(checkUnrecognizedFigures("Fit 2 clips.", "Fit 2 clips"), { grounded: true, unsupported: [] });
});

test("a number printed bare only inside an identifier does not excuse a dropped unit", () => {
  // Resistance tables print "Below 1 Ω" beside pin labels such as "A-1": the
  // label's 1 is a name, not the figure printed without a unit.
  assert.equal(
    figureDetailOf("Between pins K-1 and K-2 the reading stays below 1.", "Between pins K-1 and K-2 the reading stays below 1 Ω at all times"),
    "unit_missing"
  );
  // With no unit-bearing 1 in the quote, the label still grounds the number as before.
  assert.equal(figureDetailOf("Probe pin 1 of the harness plug.", "Probe pin K-1 of the harness plug with the meter"), null);
  // And a 1 the quote prints bare outside any identifier still grounds it.
  assert.equal(
    figureDetailOf("Probe pin 1 of the harness plug.", "Probe pin 1 of the harness plug: below 1 Ω"),
    null
  );
});

// ---- A unit printed apart from its figure, and a coincidental bare printing ----
//
// Two holes left after unit_missing. (1) The quote prints the unit once, in a
// table header or in the next cell, so no specification span covers the
// figure and a claim's bare "37" passed as a number the quote "prints bare".
// (2) The quote prints the value with a unit AND the same number bare as a
// terminal, pin, step, or count, and that unrelated printing excused the
// claim's unitless figure. All wording here is invented; none is manual text.

const HEADER_ROW_TABLE = "Torque specifications (N·m) | Oil drain plug | 37 | Oil filter cap | 25";
const NEXT_CELL_TABLE = "Part | Torque | Unit | Oil drain plug | 37 | N·m";

test("a figure whose unit is printed only in its header or next cell needs that unit in the claim", () => {
  for (const [claim, quote] of [
    ["The oil drain plug torque is 37.", HEADER_ROW_TABLE],
    ["The oil filter cap torque is 25.", HEADER_ROW_TABLE],
    ["The oil drain plug torque is 37.", NEXT_CELL_TABLE],
    ["The mounting bolt torque is 37.", "Torque (N·m): mounting bolt 37"],
    ["The terminal voltage is 11 to 14.", "Terminal voltage (V): 11 to 14"],
    ["The oil pan drain plug torque is 37.", "Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 377 27"],
    // A bracketed unit after the figure is that figure's header too.
    ["The lead strip length is 6 to 9.", "Strip the lead 6 to 9 (mm) before crimping the sleeve"],
  ]) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].reason, "unrecognized_figure", claim);
    assert.equal(result.rejected[0].detail, "unit_missing", claim);
    assert.match(result.gaps[0], /leaves out the unit/, claim);
    assert.match(result.gaps[0], /\[unverified value\]/, claim);
  }
});

test("a claim that keeps the header or next-cell unit still verifies", () => {
  for (const [claim, quote] of [
    ["The oil drain plug torque is 37 N·m.", HEADER_ROW_TABLE],
    ["The oil drain plug torque is 37 N·m.", NEXT_CELL_TABLE],
    ["The mounting bolt torque is 37 N·m.", "Torque (N·m): mounting bolt 37"],
    ["The terminal voltage is 11 to 14 V.", "Terminal voltage (V): 11 to 14"],
  ]) {
    assert.equal(figureDetailOf(claim, quote), null, claim);
  }
});

test("an unrelated bare printing does not excuse a figure the quote prints with a unit", () => {
  for (const [claim, quote] of [
    ["The ground voltage is 1.", "Connect terminal 1 to ground. Ground voltage: 1 V"],
    ["The guide gap is 3.", "Lift pin 3 out first. Guide gap: 3 mm"],
    ["The bracket bolt torque is 10.", "Seat the bracket bolt (10) by hand. Bracket bolt torque: 10 N·m"],
    ["The lid clearance is 2.", "Do step 2 before the lid. Lid clearance: 2 mm"],
    ["The clip gap is 4.", "Release the 4 clips first. Clip gap: 4 mm"],
    // A shared function word ("to 1" and "to 1") says nothing about which 1 it is.
    ["Set the sender voltage to 1.", "Turn the knob to 1 first. Sender voltage: 1 V"],
  ]) {
    const result = verifySingleClaim(claim, quote);

    assert.equal(result.documentSupported.length, 0, claim);
    assert.equal(result.rejected[0].detail, "unit_missing", claim);
  }
});

test("terminals, pins, steps, counts, and part numbers keep verifying beside a united figure", () => {
  for (const [claim, quote] of [
    // The claim restates the bare printing itself.
    ["Connect terminal 1 to ground.", "Connect terminal 1 to ground. Ground voltage: 1 V"],
    ["Lift pin 3 out first.", "Lift pin 3 out first. Guide gap: 3 mm"],
    ["Seat the bracket bolt (10) by hand.", "Seat the bracket bolt (10) by hand. Bracket bolt torque: 10 N·m"],
    ["Do step 2 before the lid.", "Do step 2 before the lid. Lid clearance: 2 mm"],
    ["Release the 4 clips first.", "Release the 4 clips first. Clip gap: 4 mm"],
    // A reference, a count, and a step marker beside a header unit.
    ["Probe terminal 2 of the sender plug.", "Probe terminal 2 of the sender plug. Sender voltage (V): 11 to 14"],
    ["Probe terminal 2 and read the sender.", "Probe terminal 2 and read the sender (V): 12"],
    ["Remove the 4 cover bolts.", "Remove the 4 cover bolts, then torque (N·m): cover bolt 37"],
    ["Step 2 torques the cover bolt.", "2. Torque (N·m): cover bolt 37"],
    ["Order seal 90919-01253 for the cover.", "Order seal 90919-01253 for the cover. Torque (N·m): cover bolt 25"],
    // A count or a wait right before its plural word, beside a header unit.
    ["Release 4 clips.", "Release 4 clips, then torque (N·m): cover bolt 37"],
    ["Wait 30 seconds before reading.", "Wait 30 seconds before reading the sender (V): 12"],
    // A unit word in prose, a step or connector letter, and a sentence ending in
    // "in" are not column headers (measured shapes, 2026-11-16).
    ["The counter steps 4 times in every 150 drum turns.", "In every 150 drum turns at a high rpm, the counter steps 4 times"],
    ["In step (A), loosen 1 or 2 of the clamp screws.", "In step (A), loosen 1 or 2 of the clamp screws"],
    ["Probe pin 3 of connector J4(L) with the lead.", "Probe pin 3 of connector J4(L) with the lead"],
    ["Pressing the reset key 15 times or more locks the panel.", "Pressing the reset key 15 times or more locks the panel it sits in"],
    ["Set the lever to 3 and press in.", "Set the lever to 3 and press in."],
    // A multiplier in a formula beside a bracketed unit.
    ["The duty ratio is the on time / cycle x 100.", "Duty ratio = on time / cycle x 100 (%)"],
    // A number the quote prints only bare is unchanged.
    ["Fit 2 clips.", "Fit 2 clips"],
  ]) {
    assert.equal(figureDetailOf(claim, quote), null, claim);
  }
});

test("only the figure's own sentence header makes a bare table number a united figure", () => {
  const twoRows = "Torque (N·m): cover bolt 37. Quantity: cover bolts 4";

  // The count row prints no unit header of its own.
  assert.equal(figureDetailOf("The cover bolt quantity is 4.", twoRows), null);
  // The torque row does.
  assert.equal(figureDetailOf("The cover bolt torque is 37.", twoRows), "unit_missing");
});

// The model picks its own quote, so it can start below the header that holds
// the unit, or stop before the next cell that holds it. The cited chunk still
// prints that unit in the figure's sentence, so the claim must keep it.
/** The rejection detail for a claim whose quote is cut from a longer chunk. */
function cutQuoteDetailOf(claim, quote, chunkText) {
  const result = verifyEvidence(
    payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
    [chunk({ chunkText })]
  );

  return result.documentSupported.length ? null : result;
}

test("a quote cut below its header or before its unit cell still needs the unit", () => {
  for (const [claim, quote, chunkText] of [
    ["The oil drain plug torque is 37.", "Oil drain plug 37", "Torque (N·m): oil drain plug 37, filter cap 25"],
    ["The filter cap torque is 25.", "filter cap 25", "Torque (N·m): oil drain plug 37, filter cap 25"],
    ["The oil drain plug torque is 37.", "Oil drain plug | 37", "Part | Torque | Oil drain plug | 37 | N·m"],
    ["The terminal voltage is 11 to 14.", "11 to 14", "Terminal voltage (V): 11 to 14"],
    // Spacing and case differ between the quote and the chunk, as in extracted text.
    ["The oil drain plug torque is 37.", "oil drain plug 37", "TORQUE (N·m):  Oil   drain plug\n37"],
  ]) {
    const result = cutQuoteDetailOf(claim, quote, chunkText);

    assert.ok(result, claim);
    assert.equal(result.rejected[0].reason, "unrecognized_figure", claim);
    assert.equal(result.rejected[0].detail, "unit_missing", claim);
    // The gap still hides the figure it could not verify.
    assert.match(result.gaps[0], /\[unverified value\]/, claim);
  }
});

test("a cut quote is read only within the figure's own sentence of the chunk", () => {
  // The header belongs to another sentence of the chunk.
  assert.equal(
    cutQuoteDetailOf(
      "The cover bolt quantity is 4.",
      "Quantity: cover bolts 4",
      "Torque (N·m): cover bolt 37. Quantity: cover bolts 4"
    ),
    null
  );
  // A count beside a header in the chunk is still a count.
  assert.equal(
    cutQuoteDetailOf("Remove the 4 cover bolts.", "Remove the 4 cover bolts", "Remove the 4 cover bolts, then torque (N·m): cover bolt 37"),
    null
  );
  // One placement of the quote with no unit is enough, as in the planner.
  assert.equal(
    cutQuoteDetailOf("The drain plug batch is 37.", "drain plug 37", "Batch: drain plug 37 marks. Torque (N·m): drain plug 37"),
    null
  );
  // ...but a "placement" inside a longer number ("37" in "375") is no placement.
  assert.equal(
    cutQuoteDetailOf("The drain plug torque is 37.", "drain plug 37", "Batch: drain plug 375 marks. Torque (N·m): drain plug 37")
      ?.rejected[0].detail,
    "unit_missing"
  );
});

test("checkUnrecognizedFigures reads the cited chunk around a cut quote", () => {
  const chunkText = "Torque (N·m): oil drain plug 37, filter cap 25";

  // Without the chunk only the quote is read, as before.
  assert.deepEqual(checkUnrecognizedFigures("Torque it to 37.", "oil drain plug 37"), {
    grounded: true,
    unsupported: [],
  });
  assert.deepEqual(checkUnrecognizedFigures("Torque it to 37.", "oil drain plug 37", chunkText), {
    grounded: false,
    unsupported: [{ raw: "37", index: 13 }],
    detail: "unit_missing",
  });
  // A claim keeping the chunk's header unit over the same number states it.
  assert.equal(
    checkUnrecognizedFigures("Oil drain plug (N·m): 37", "oil drain plug 37", chunkText).grounded,
    true
  );
  // The chunk only adds rejections: a header unit printed outside the quote
  // never makes a figure the quote alone rejects verify.
  const quote = "cover 37. Torque: bolt 37 N·m";
  assert.equal(checkUnrecognizedFigures("Bolt (ft-lbf): 37", quote).grounded, false);
  assert.equal(
    checkUnrecognizedFigures("Bolt (ft-lbf): 37", quote, "Torque (ft-lbf): cover 37. Torque: bolt 37 N·m").grounded,
    false
  );
});

// Two rules found untested by mutation (2026-11-17 review). Each makes the
// check stricter or keeps a real coincidence from excusing a dropped unit.
test("a short bracket before a number is skipped when matching its neighbor word", () => {
  // "fuse (15 A) 1" and "fuse 1" are the same fuse 1.
  assert.equal(figureDetailOf("Check fuse 1.", "Check fuse (15 A) 1 first. Fuse gap: 1 mm"), null);
});

test("a word ending in ss after a number is not a plural count", () => {
  // "37 brass" names no count, so the 37 stays under its header unit.
  assert.equal(figureDetailOf("The banjo bolt torque is 37.", "Torque (N·m): banjo bolt 37 brass washer side"), "unit_missing");
  // A real plural is still a count.
  assert.equal(figureDetailOf("Fit 37 washers.", "Torque (N·m): fit 37 washers on the banjo bolt"), null);
});

test("checkUnrecognizedFigures reads header and next-cell units as the figure's unit", () => {
  assert.deepEqual(checkUnrecognizedFigures("Torque it to 37.", "Torque (N·m): bolt 37"), {
    grounded: false,
    unsupported: [{ raw: "37", index: 13 }],
    detail: "unit_missing",
  });
  assert.deepEqual(checkUnrecognizedFigures("Torque it to 37.", "Bolt | 37 | N·m"), {
    grounded: false,
    unsupported: [{ raw: "37", index: 13 }],
    detail: "unit_missing",
  });
});

// Shapes found by measuring the rules above on the real corpus (2026-11-16
// snapshot, invented wording here): each was a claim restating its own quote,
// or a step result citing its step, newly rejected although it drops no unit.
test("a claim that prints the same header unit as its quote keeps verifying", () => {
  const strip = "Strip the lead 8 to 11 (mm) before crimping the sleeve.";

  assert.equal(figureDetailOf(strip, strip), null);
  // The claim's own header must be the quote's unit, not any unit.
  assert.equal(
    figureDetailOf("Strip the lead 8 to 11 (in.) before crimping the sleeve.", strip),
    "unit_missing"
  );
  // And it must sit over the same number: 12 is printed nowhere.
  assert.equal(verifySingleClaim("Strip the lead 8 to 12 (mm) before crimping the sleeve.", strip).documentSupported.length, 0);
});

test("the nearest content word on each side decides whether two printings are one", () => {
  // Only function words stand right beside the bare 3,000; the sentence quotes itself.
  const interval = "Count 2 for every 3,000 mile visit unless the total is divisible by 3,000, then stop.";
  assert.equal(figureDetailOf(interval, interval), null);

  // Measured by a parallel session too, as invented equivalents: a note quoting itself
  // that prints a value with a unit and bare, and a fuse step citing its check.
  const note = "Repeat the service every 5,000 Mile interval unless the total is already divisible by 5,000";
  assert.equal(figureDetailOf(note, note), null);
  assert.equal(figureDetailOf("Check the No. 1 fuse first.", "Check the No. 1 (15 A) fuse: Always Below 1 Ω"), null);

  // Function words after the number are skipped too ("3 to the right").
  assert.equal(figureDetailOf("Turn it 3 to the right stop.", "Turn knob 3 to the right stop first. Knob gap: 3 mm"), null);
  // A step letter "(A)" heads nothing, even for a claim that does not copy it.
  assert.equal(figureDetailOf("Loosen 1 or 2 of the clamp screws.", "In step (A), loosen 1 or 2 of the clamp screws"), null);

  // A short bracketed rating between the number and its word is skipped.
  assert.equal(figureDetailOf("1 fuse checks out.", "1 (15 A) fuse reading below 1 Ω at the socket"), null);

  // Still not the same 1: different content words on both sides.
  assert.equal(figureDetailOf("The socket reading is 1.", "1 (15 A) fuse reading below 1 Ω at the socket"), "unit_missing");
});

test("a degree or percent sign is a header only in brackets", () => {
  // Scanned wiring diagrams print stray degree signs side by side.
  assert.equal(figureDetailOf("Mark 4 on the dial.", "Mark 4 on the dial ° ° face"), null);
  // In brackets it still heads its row.
  assert.equal(figureDetailOf("The duty is 40.", "Duty (%): 40 at idle"), "unit_missing");
});

// Found while closing the holes above, fixed by N4-U: a claim that states a
// unit, but the wrong one for its column, used to verify, because the bare-
// number header fallback accepted any header unit anywhere in the quote. Each
// row of a unit-header table is now read cell by cell (unitColumnCells); the
// evidence oracle's N4-U rows and unitColumns.test.js hold the full picture.
for (const [id, claim, quote] of [
  ["wrong column", "The oil pan drain plug torque is 37 ft-lbf.", "Part tightened N*m kgf*cm ft.*lbf Oil pan drain plug 37 377 27"],
]) {
  test(`a ${id} unit is not the figure's unit (N4-U)`, () => {
    assert.equal(verifySingleClaim(claim, quote).documentSupported.length, 0);
  });
}

// ---- Vehicle applicability (N5 P3) ----
//
// The last check: which engine the manual prints the cited figure for. Every
// string is SYNTHETIC. The owner profile is passed explicitly; omitted, it is
// unknown, and unknown never matches an engine-scoped figure.

const OWNER_2ZR = { ...EMPTY_APPLICABILITY_PROFILE, engineCode: "2ZR-FE" };

function verifyScoped(claim, quote, chunkText, { profile = OWNER_2ZR, scopeAtStart, scopeVersion } = {}) {
  return verifyEvidence(
    payload({ documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }] }),
    [chunk({ chunkText, ...(scopeAtStart === undefined ? {} : { scopeAtStart, scopeVersion }) })],
    { applicabilityProfile: profile }
  );
}

test("the reported defect: a 2AZ-FE figure no longer verifies a 2ZR-FE claim (N5 P3)", () => {
  const chunkText = "Oil drain plug. 2AZ-FE engine: oil drain plug 40 N*m.";
  const result = verifyScoped(
    "For the 2ZR-FE, the oil drain plug torque is 40 N*m.",
    "2AZ-FE engine: oil drain plug 40 N*m",
    chunkText
  );

  assert.equal(result.documentSupported.length, 0);
  assert.equal(result.rejected[0].reason, "wrong_variant");
  assert.equal(deriveEvidenceStatus(result), "not_found");
  // The gap names the other engine, never the figure.
  assert.match(result.gaps[0], /another engine, 2AZ-FE/);
  assert.doesNotMatch(result.gaps[0], /40/);
});

test("an accepted claim says what the source states about the engine, and nothing more", () => {
  const own = verifyScoped("The oil drain plug torque is 37 N*m.", "2ZR-FE engine: oil drain plug 37 N*m", "Lubrication. 2ZR-FE engine: oil drain plug 37 N*m");
  assert.deepEqual(own.documentSupported[0].applicability, { verdict: "applies", engine: "2ZR-FE", excludedEngine: null });

  const unmarked = verifyScoped("The oil drain plug torque is 37 N*m.", "Oil drain plug 37 N*m", "Oil drain plug 37 N*m");
  assert.deepEqual(unmarked.documentSupported[0].applicability, { verdict: "not_stated", engine: null, excludedEngine: null });
});

test("with no engine code saved, an engine-scoped figure is refused and the gap says why", () => {
  const result = verifyScoped(
    "The oil drain plug torque is 37 N*m.",
    "2ZR-FE engine: oil drain plug 37 N*m",
    "2ZR-FE engine: oil drain plug 37 N*m",
    { profile: EMPTY_APPLICABILITY_PROFILE }
  );

  assert.equal(result.rejected[0].reason, "variant_unresolved");
  assert.equal(result.rejected[0].detail, "owner_engine_unknown");
  assert.match(result.gaps[0], /engine code is not set in Settings/);

  // The same is true when no profile is passed at all.
  const defaulted = verifyEvidence(
    payload({ documentSupported: [{ claim: "The oil drain plug torque is 37 N*m.", sourceId: "S1", evidenceQuote: "2ZR-FE engine: oil drain plug 37 N*m" }] }),
    [chunk({ chunkText: "2ZR-FE engine: oil drain plug 37 N*m" })]
  );
  assert.equal(defaulted.rejected[0].reason, "variant_unresolved");
});

test("a current stored entry scope is read from the chunk; a stale one is ignored", () => {
  const inside2az = JSON.stringify({ engine: { value: "2AZ-FE", exclude: false, kind: "inline_for" }, plant: null });
  const quote = "Oil drain plug 40 N*m";

  const current = verifyScoped("The oil drain plug torque is 40 N*m.", quote, quote, {
    scopeAtStart: inside2az,
    scopeVersion: ENTRY_SCOPE_VERSION,
  });
  assert.equal(current.rejected[0].reason, "wrong_variant");

  const stale = verifyScoped("The oil drain plug torque is 40 N*m.", quote, quote, {
    scopeAtStart: inside2az,
    scopeVersion: "scope-v0",
  });
  assert.deepEqual(stale.documentSupported[0].applicability, { verdict: "not_stated", engine: null, excludedEngine: null });
});

test("in a two-engine table the claim's own row decides, not a row printing the same number for another part", () => {
  const chunkText = "2ZR-FE: oil drain plug 37 N*m 2AZ-FE: oil filter cap 37 N*m";
  // The 37 N*m the claim names is the filter cap's, in the 2AZ-FE row.
  const cap = verifyScoped("The oil filter cap torque is 37 N*m.", chunkText, chunkText);
  assert.equal(cap.rejected[0]?.reason, "wrong_variant");

  const plug = verifyScoped("The oil drain plug torque is 37 N*m.", chunkText, `Lubrication. ${chunkText}`);
  assert.deepEqual(plug.documentSupported[0]?.applicability, { verdict: "applies", engine: "2ZR-FE", excludedEngine: null });
});

test("earlier checks still decide first: a wrong unit-column figure is refused as before (N4-U)", () => {
  const table = "2ZR-FE engine: Torque N*m kgf*cm ft.*lbf drain plug 37 377 27";
  const wrong = verifyScoped("The drain plug torque is 377 N*m.", table, table);
  assert.equal(wrong.rejected[0].reason, "numeric_anomaly");

  const right = verifyScoped("The drain plug torque is 37 N*m.", table, `Lubrication. ${table}`);
  assert.equal(right.documentSupported.length, 1, JSON.stringify(right.rejected));
  assert.equal(right.documentSupported[0].applicability.verdict, "applies");
});
