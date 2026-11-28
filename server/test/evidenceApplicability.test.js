import assert from "node:assert/strict";
import test from "node:test";

// Pure leaf: no database, no network. Every string is SYNTHETIC manual-style
// text written for this file (the repository is public).
import {
  ENTRY_SCOPE_VERSION,
  claimEngines,
  judgeClaimApplicability,
  readEntryScope,
  scopeSegmentsForChunk,
} from "../src/services/evidenceApplicability.js";
import { APPLICABILITY_SCOPE_VERSION, scopeAt } from "../src/services/applicabilityScope.js";

const OWNER = { engineCode: "2ZR-FE", buildPlant: null, transmissionCode: null, hasVsc: null, hasSmartKey: null };
const UNKNOWN = { engineCode: null, buildPlant: null, transmissionCode: null, hasVsc: null, hasSmartKey: null };

const at = (text, needle) => {
  const index = text.indexOf(needle);
  assert.ok(index >= 0, `fixture: ${needle} not in ${text}`);
  return index;
};

function judgeFigure({ chunkText, figure, claimText = "The torque is 40 N*m.", profile = OWNER, entry = null }) {
  return judgeClaimApplicability({
    claimText,
    chunkText,
    entryScope: entry,
    isSpecification: true,
    positions: [at(chunkText, figure)],
    spans: [],
    profile,
  });
}

// ---- Stored entry scope: only a current, well-formed one is trusted ----

test("the entry-scope version is the tagger's version", () => {
  assert.equal(ENTRY_SCOPE_VERSION, APPLICABILITY_SCOPE_VERSION);
});

test("a current stored scope is read; absent, stale, and malformed ones are not", () => {
  const stored = JSON.stringify({ engine: { value: "2AZ-FE", exclude: false, kind: "inline_for" }, plant: null });

  assert.deepEqual(readEntryScope(stored, ENTRY_SCOPE_VERSION), {
    status: "current",
    scope: { engine: { value: "2AZ-FE", exclude: false, kind: "inline_for" }, plant: null },
  });
  assert.deepEqual(readEntryScope(null, null), { status: "absent", scope: null });
  assert.deepEqual(readEntryScope(stored, "scope-v999"), { status: "stale", scope: null });
  for (const bad of [
    "{not json",
    JSON.stringify({ engine: { value: 7, exclude: false, kind: "inline_for" }, plant: null }),
    JSON.stringify({ engine: { value: "2AZ-FE", kind: "inline_for" }, plant: null }),
    JSON.stringify({ engine: { value: "2AZ-FE", exclude: false, kind: "made_up" }, plant: null }),
    JSON.stringify({ engine: { unresolved: "yes", kind: "legend" }, plant: null }),
    JSON.stringify([1, 2]),
  ]) {
    assert.deepEqual(readEntryScope(bad, ENTRY_SCOPE_VERSION), { status: "unreadable", scope: null }, bad);
  }
});

// ---- Engines a claim names ----

test("a claim's engines are read like the manual's, header and designation excluded", () => {
  assert.deepEqual(claimEngines("For the 2ZR-FE, the torque is 37 N*m."), { engines: ["2ZR-FE"], unreadable: false });
  assert.deepEqual(claimEngines("The 2AZ-FE engine uses 40 N*m."), { engines: ["2AZ-FE"], unreadable: false });
  assert.deepEqual(claimEngines("The torque is 37 N*m."), { engines: [], unreadable: false });
  // The vehicle descriptor names the car, not a variant row.
  assert.deepEqual(claimEngines("For the 2009 Corolla L4 1.8L 2ZR-FE, the torque is 37 N*m."), {
    engines: [],
    unreadable: false,
  });
  // An exclusion or an unreadable code cannot be compared, so it is flagged.
  assert.equal(claimEngines("On engines except 2AZ-FE the torque is 37 N*m.").unreadable, true);
  assert.equal(claimEngines("For the 2A2-FE, the torque is 37 N*m.").unreadable, true);
});

// ---- Chunk-level scope, seeded from the stored entry scope ----

test("an inherited block stays in force until something ends it, then reads unresolved", () => {
  const text = "Bolt 25 N*m. 3. INSTALL COVER Bolt 30 N*m";
  const segments = scopeSegmentsForChunk(text, {
    engine: { value: "2AZ-FE", exclude: false, kind: "inline_for" },
    plant: null,
  });

  assert.deepEqual(scopeAt(segments, at(text, "25")).engine, { value: "2AZ-FE", exclude: false, kind: "inline_for" });
  // The stored scope does not say which title the block sat under.
  assert.equal("unresolved" in (scopeAt(segments, at(text, "30")).engine || {}), true);
});

test("an inherited title carries through the chunk; an inherited legend never ends", () => {
  const title = { engine: { value: "2ZR-FE", exclude: false, kind: "article_title" }, plant: null };
  const text = "Bolt 25 N*m. 3. INSTALL COVER Bolt 30 N*m";
  assert.deepEqual(scopeAt(scopeSegmentsForChunk(text, title), at(text, "30")).engine, title.engine);

  const legend = { engine: { unresolved: true, kind: "legend" }, plant: null };
  const segments = scopeSegmentsForChunk("Vehicle > Engine > Other Article Bolt 25 N*m", legend);
  assert.deepEqual(scopeAt(segments, 40).engine, { unresolved: true, kind: "legend" });
});

test("with no entry scope, the chunk is read on its own exactly as the tagger reads it", () => {
  const text = "2AZ-FE engine: oil drain plug 40 N*m";
  assert.equal(scopeAt(scopeSegmentsForChunk(text, null), at(text, "40")).engine.value, "2AZ-FE");
});

// ---- Specification claims ----

test("the reported defect: a 2AZ-FE row never verifies a 2ZR-FE claim", () => {
  const chunkText = "2AZ-FE engine: oil drain plug 40 N*m";
  const named = judgeFigure({ chunkText, figure: "40", claimText: "For the 2ZR-FE, the oil drain plug torque is 40 N*m." });
  assert.equal(named.accept, false);
  assert.equal(named.reason, "wrong_variant");
  assert.equal(named.otherEngine, "2AZ-FE");

  const unnamed = judgeFigure({ chunkText, figure: "40", claimText: "The oil drain plug torque is 40 N*m." });
  assert.equal(unnamed.accept, false);
  assert.equal(unnamed.reason, "wrong_variant");
});

test("the owner's own row verifies and says which engine the source states", () => {
  const verdict = judgeFigure({ chunkText: "2ZR-FE engine: oil drain plug 37 N*m", figure: "37" });
  assert.deepEqual(
    { accept: verdict.accept, verdict: verdict.verdict, engine: verdict.engine },
    { accept: true, verdict: "applies", engine: "2ZR-FE" }
  );
});

test("an unmarked figure verifies as not_stated, never as applies", () => {
  for (const chunkText of [
    "Brake pad lining thickness 12.0 mm",
    // The account header names the account's car, not the article's engine.
    "2009 Toyota Corolla L4-1.8L (2ZR-FE) Brake pad lining thickness 12.0 mm",
  ]) {
    const verdict = judgeFigure({ chunkText, figure: "12.0" });
    assert.equal(verdict.accept, true, chunkText);
    assert.equal(verdict.verdict, "not_stated", chunkText);
    assert.equal(verdict.engine, null, chunkText);
  }
});

test("an unknown owner engine never matches a scoped figure, whichever engine it is", () => {
  for (const chunkText of ["2ZR-FE engine: oil drain plug 37 N*m", "2AZ-FE engine: oil drain plug 37 N*m"]) {
    const verdict = judgeFigure({ chunkText, figure: "37", profile: UNKNOWN });
    assert.equal(verdict.accept, false, chunkText);
    assert.equal(verdict.reason, "variant_unresolved", chunkText);
    assert.equal(verdict.detail, "owner_engine_unknown", chunkText);
  }
  // An unscoped figure does not depend on the profile.
  assert.equal(judgeFigure({ chunkText: "Bolt 37 N*m", figure: "37", profile: UNKNOWN }).accept, true);
});

test("a claim naming an engine its figure is not scoped to is refused", () => {
  const unstated = judgeFigure({
    chunkText: "Brake pad lining thickness 12.0 mm",
    figure: "12.0",
    claimText: "For the 2ZR-FE, the brake pad lining thickness is 12.0 mm.",
  });
  assert.equal(unstated.accept, false);
  assert.equal(unstated.reason, "variant_unresolved");
  assert.equal(unstated.detail, "claim_engine_not_stated");

  const contradicted = judgeFigure({
    chunkText: "2AZ-FE engine: oil drain plug 40 N*m",
    figure: "40",
    claimText: "For the 2AZ-FE, the oil drain plug torque is 40 N*m.",
  });
  assert.equal(contradicted.accept, false);
  assert.equal(contradicted.reason, "wrong_variant");

  // Named and scoped alike, and the owner's: accepted.
  const agreed = judgeFigure({
    chunkText: "2ZR-FE engine: oil drain plug 37 N*m",
    figure: "37",
    claimText: "For the 2ZR-FE, the oil drain plug torque is 37 N*m.",
  });
  assert.equal(agreed.accept, true);
  assert.equal(agreed.verdict, "applies");
});

test("a heading establishes the scope even when the quoted row names no engine", () => {
  const own = "Vehicle > Engine > Oil > Replacement (2ZR-FE) NOTICE: Use a new gasket. Oil drain plug torque 37 N*m";
  assert.equal(judgeFigure({ chunkText: own, figure: "37" }).verdict, "applies");

  const other = "Vehicle > Engine > Oil > Replacement (2AZ-FE) NOTICE: Use a new gasket. Oil drain plug torque 40 N*m";
  assert.equal(judgeFigure({ chunkText: other, figure: "40" }).reason, "wrong_variant");
});

test("the stored entry scope decides for a chunk that prints no marker of its own", () => {
  const chunkText = "Oil drain plug torque 40 N*m";
  const block = { engine: { value: "2AZ-FE", exclude: false, kind: "inline_for" }, plant: null };
  assert.equal(judgeFigure({ chunkText, figure: "40", entry: block }).reason, "wrong_variant");

  const title = { engine: { value: "2ZR-FE", exclude: false, kind: "article_title" }, plant: null };
  assert.equal(judgeFigure({ chunkText, figure: "40", entry: title }).verdict, "applies");
});

test("conflicting scope: the marker nearest the figure decides, and an inherited legend refuses", () => {
  // The chunk sits in a 2ZR-FE article but the figure is in a 2AZ-FE block.
  const chunkText = "Bolt 25 N*m (for 2AZ-FE) Bolt 30 N*m";
  const title = { engine: { value: "2ZR-FE", exclude: false, kind: "article_title" }, plant: null };
  assert.equal(judgeFigure({ chunkText, figure: "25", entry: title }).verdict, "applies");
  assert.equal(judgeFigure({ chunkText, figure: "30", entry: title }).reason, "wrong_variant");

  const legend = { engine: { unresolved: true, kind: "legend" }, plant: null };
  const verdict = judgeFigure({ chunkText: "Bolt 25 N*m", figure: "25", entry: legend });
  assert.equal(verdict.reason, "variant_unresolved");
  assert.equal(verdict.detail, "scope_unresolved");
});

test("ambiguous markers refuse: a column header and an unreadable code", () => {
  const header = "Idle speed 2ZR-FE 2AZ-FE 650 rpm 700 rpm";
  for (const figure of ["650", "700"]) {
    const verdict = judgeFigure({ chunkText: header, figure });
    assert.equal(verdict.reason, "variant_unresolved", figure);
    assert.equal(verdict.detail, "scope_unresolved", figure);
  }

  assert.equal(judgeFigure({ chunkText: "2A2-FE engine: bolt 40 N*m", figure: "40" }).reason, "variant_unresolved");
});

test("an exclusion is read as written", () => {
  assert.equal(judgeFigure({ chunkText: "Except 2AZ-FE: bolt 37 N*m", figure: "37" }).verdict, "applies");
  assert.equal(judgeFigure({ chunkText: "Except 2ZR-FE: bolt 40 N*m", figure: "40" }).reason, "wrong_variant");
});

test("a value both engines print verifies from the owner's printing, not from the other's alone", () => {
  const both = "Compressor bolt (for 2ZR-FE) 25 N*m (for 2AZ-FE) 25 N*m";
  const first = both.indexOf("25");
  const second = both.indexOf("25", first + 1);
  const judge = (positions) =>
    judgeClaimApplicability({
      claimText: "The compressor bolt torque is 25 N*m.",
      chunkText: both,
      entryScope: null,
      isSpecification: true,
      positions,
      spans: [],
      profile: OWNER,
    });

  assert.equal(judge([first, second]).verdict, "applies");
  assert.equal(judge([second]).reason, "wrong_variant");
});

test("a specification that cannot be placed in its chunk is refused", () => {
  const verdict = judgeClaimApplicability({
    claimText: "The bolt torque is 25 N*m.",
    chunkText: "Bolt 25 N*m",
    entryScope: null,
    isSpecification: true,
    positions: [],
    spans: [],
    profile: OWNER,
  });
  assert.equal(verdict.accept, false);
  assert.equal(verdict.detail, "not_placed");
});

// ---- Statements (no specification) ----

function judgeStatement({ chunkText, quote, claimText, profile = OWNER, entry = null }) {
  const start = at(chunkText, quote);
  return judgeClaimApplicability({
    claimText,
    chunkText,
    entryScope: entry,
    isSpecification: false,
    positions: [],
    spans: [{ start, end: start + quote.length }],
    profile,
  });
}

test("a step printed only for another engine is refused; an unmarked or unclear step is kept", () => {
  const other = judgeStatement({
    chunkText: "(for 2AZ-FE) Remove the timing chain cover bolts in sequence.",
    quote: "Remove the timing chain cover bolts in sequence",
    claimText: "Remove the timing chain cover bolts in sequence.",
  });
  assert.equal(other.accept, false);
  assert.equal(other.reason, "wrong_variant");

  const unmarked = judgeStatement({
    chunkText: "Remove the timing chain cover bolts in sequence.",
    quote: "Remove the timing chain cover bolts in sequence",
    claimText: "Remove the timing chain cover bolts in sequence.",
  });
  assert.deepEqual([unmarked.accept, unmarked.verdict], [true, "not_stated"]);

  // An unknown owner engine cannot reject a step, but the step is not "applies".
  const unknown = judgeStatement({
    chunkText: "(for 2AZ-FE) Remove the timing chain cover bolts in sequence.",
    quote: "Remove the timing chain cover bolts in sequence",
    claimText: "Remove the timing chain cover bolts in sequence.",
    profile: UNKNOWN,
  });
  assert.deepEqual([unknown.accept, unknown.verdict], [true, "unresolved"]);

  // A step naming the owner's engine in a quote that also runs unmarked text.
  const mentions = judgeStatement({
    chunkText: "Install spark plug 90919-01253 on the 2ZR-FE engine.",
    quote: "Install spark plug 90919-01253 on the 2ZR-FE engine",
    claimText: "On the 2009 2ZR-FE engine, install spark plug 90919-01253.",
  });
  assert.equal(mentions.accept, true);
});
