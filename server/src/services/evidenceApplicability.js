// Vehicle applicability of one verified claim (N5 P3, docs/n5-applicability-design.md §6.2).
//
// The manuals print some specifications per engine, often in one table: a
// 2ZR-FE row and a 2AZ-FE row two lines apart. Every other evidence check asks
// whether the quote prints the claim's figure for the claim's part. This one
// asks WHICH ENGINE the manual prints that figure for, at the figure's own
// position in the cited chunk, and compares it with the owner's engine code
// (Settings -> Variant details) and with any engine the claim itself names.
//
// Four verdicts, kept apart on purpose:
//   applies        the source scopes the figure to the owner's engine
//   not_stated     the source names no engine for it (most of the library)
//   unresolved     the source is ambiguous -- a column header, a legend, an
//                  unreadable code -- or the owner's engine code is unknown
//   other_variant  the source scopes it to another engine
// Only `applies` says the source states the owner's engine. `not_stated` is
// accepted, as every claim was before this check, but is never reported as
// applying. A specification is refused unless it is `applies` or `not_stated`;
// a statement with no figure is refused only when it is `other_variant`.
//
// Unknown is never compatible: with no engine code saved, a figure the manual
// scopes to ANY engine is `unresolved` (vehicleApplicabilityProfile.js).
//
// Where the scope comes from: the tagger (applicabilityScope.js) reads the
// chunk's own markers -- article titles, "(for X)" blocks, "X engine:" row
// labels, legends, column headers -- seeded with the scope stored for the
// chunk's first word (the entry scope P2 stores) when that was computed by the
// tagger version in use now. An absent, stale, or unreadable stored scope is
// ignored, so such a chunk is judged by its own text alone: the check is then
// no weaker than none, but it cannot see a block or title that started before
// the chunk (documented in docs/api.md).
//
// Pure leaf: imports only the tagger, so the Ask verifier (and later the
// planner, N5 P6) can share it without a database.

import {
  APPLICABILITY_SCOPE_VERSION,
  KNOWN_ENGINE_CODES,
  PLANT_VALUES,
  classifyScope,
  findScopeMarkers,
  resolveSegments,
  scopeAt,
} from "./applicabilityScope.js";

/** The stored scope is trusted only when it was computed by these rules. */
export const ENTRY_SCOPE_VERSION = APPLICABILITY_SCOPE_VERSION;

// What the tagger can store for one axis at a chunk's first word, and nothing
// else (PR #210 review: a current-version scope was trusted on its version
// alone, so "except BANANA" read as applying to every engine). A value comes
// only from a title, a block, or a row label, and is a code the tagger reads
// on that axis; an unresolved scope comes from a legend, a column header, an
// unreadable code, a passing mention, or a title that could not be read as one
// variant. `inherited_block` and `mixed_quote` are made here, never stored.
const STORED_VALUE_KINDS = new Set(["article_title", "diagram_title", "inline_for", "row_label"]);
const STORED_UNRESOLVED_KINDS = new Set([
  "article_title",
  "diagram_title",
  "legend",
  "column_header",
  "unknown_code",
  "mention",
]);
const AXIS_VALUES = { engine: new Set(KNOWN_ENGINE_CODES), plant: new Set(PLANT_VALUES) };

const hasExactlyKeys = (object, keys) =>
  Object.keys(object).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(object, key));

/**
 * One stored axis scope, or undefined when it is not one the tagger writes.
 *
 * @param {any} value
 * @param {"engine" | "plant"} axis
 * @returns {import("./applicabilityScope.js").AxisScope | undefined}
 */
function readAxis(value, axis) {
  if (value === null) {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  if (hasExactlyKeys(value, ["unresolved", "kind"])) {
    return value.unresolved === true && STORED_UNRESOLVED_KINDS.has(value.kind)
      ? { unresolved: /** @type {true} */ (true), kind: value.kind }
      : undefined;
  }
  if (
    hasExactlyKeys(value, ["value", "exclude", "kind"]) &&
    STORED_VALUE_KINDS.has(value.kind) &&
    AXIS_VALUES[axis].has(value.value) &&
    typeof value.exclude === "boolean"
  ) {
    return { value: value.value, exclude: value.exclude, kind: value.kind };
  }
  return undefined;
}

/**
 * The stored scope at a chunk's first word, if it can be trusted.
 *
 * @param {unknown} scopeAtStart the stored entry scope (JSON text)
 * @param {unknown} scopeVersion the tagger version it was stored under
 * @returns {{ status: "current" | "absent" | "stale" | "unreadable", scope: import("./applicabilityScope.js").Scope | null }}
 */
export function readEntryScope(scopeAtStart, scopeVersion) {
  if (scopeAtStart === null || scopeAtStart === undefined || scopeAtStart === "") {
    return { status: "absent", scope: null };
  }
  if (scopeVersion !== ENTRY_SCOPE_VERSION) {
    return { status: "stale", scope: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(String(scopeAtStart));
  } catch {
    return { status: "unreadable", scope: null };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !hasExactlyKeys(parsed, ["engine", "plant"])) {
    return { status: "unreadable", scope: null };
  }

  const engine = readAxis(parsed.engine, "engine");
  const plant = readAxis(parsed.plant, "plant");
  if (engine === undefined || plant === undefined) {
    return { status: "unreadable", scope: null };
  }

  return { status: "current", scope: { engine, plant } };
}

/**
 * The engine of this one vehicle's 1.8L designation: "1.8L (2ZR-FE)" in a claim
 * names the car, as the account header ("…Corolla L4-1.8L (2ZR-FE)") does.
 */
const VEHICLE_DESIGNATION_ENGINE = "2ZR-FE";

/**
 * The engines a claim names, read with the tagger's own rules: the account
 * header and the car's own "1.8L (2ZR-FE)" designation name the car, not a
 * variant, and are not counted. Any other code is -- including one written
 * after "1.8L" ("For the 1.8L (2AZ-FE)", PR #210 review 2), which the source
 * side skips but which, in a claim, explicitly names another engine. An
 * exclusion ("except 2AZ-FE") or a code the tagger cannot read makes the
 * claim's engine `unreadable`.
 *
 * @param {string} claimText
 * @returns {{ engines: string[], unreadable: boolean }}
 */
export function claimEngines(claimText) {
  const markers = findScopeMarkers(String(claimText || ""), { keepDesignations: true }).filter(
    (marker) =>
      marker.axis === "engine" && !(marker.designation && !marker.exclude && marker.value === VEHICLE_DESIGNATION_ENGINE)
  );
  const unreadable = markers.some((marker) => marker.kind === "unknown_code" || marker.exclude);
  const engines = [...new Set(markers.filter((marker) => marker.kind !== "unknown_code").map((marker) => marker.value))];

  return { engines: /** @type {string[]} */ (engines), unreadable };
}

/**
 * Scope segments of one stored chunk, seeded with its entry scope.
 *
 * @param {string} chunkText
 * @param {import("./applicabilityScope.js").Scope | null} entryScope
 */
export function scopeSegmentsForChunk(chunkText, entryScope) {
  return resolveSegments(String(chunkText || ""), { entry: entryScope || null }).segments;
}

// The words of a scope label itself: what a quote prints before a marker it
// starts on ("<", "(for ", "Except "). A stretch of the quote holding nothing
// else is the label, not text the claim could come from.
const LABEL_WORDS = /\b(?:for|except|without|w\/o|w\/|other|than|engines?|models?)\b/gi;

/** Whether a covered stretch holds any word besides label words and punctuation. */
function hasContent(text) {
  return /[A-Za-z0-9]{2,}/.test(String(text).replace(LABEL_WORDS, " "));
}

/**
 * The engine scopes of a quoted stretch: one per distinct scope among the
 * segments it covers that hold more than a label's own words. A quote that
 * starts on a heading ("<2AZ-FE> Tighten…", PR #210 review 4) is judged by the
 * text under the heading, not by the "<" before it.
 */
function spanEngineScopes(segments, chunkText, span) {
  const covered = segments.filter(
    (segment) =>
      segment.start < span.end &&
      span.start < segment.end &&
      hasContent(chunkText.slice(Math.max(segment.start, span.start), Math.min(segment.end, span.end)))
  );
  const scopes = covered.length ? covered.map((segment) => segment.scope.engine) : [scopeAt(segments, span.start).engine];
  const distinct = new Map(scopes.map((scope) => [JSON.stringify(scope ?? null), scope ?? null]));

  return [...distinct.values()];
}

// Lower is better. A statement quote mixing another engine's text with any
// other text ranks just below an ordinary unresolved placement.
const RANK = { applies: 0, not_stated: 1, unresolved: 2, mixed_other: 2.5, other_variant: 3 };
const rankOf = (placement) => (placement.refuseStatement ? RANK.mixed_other : RANK[placement.verdict]);

/**
 * One placement's verdict.
 *
 * @param {any} engineScope
 * @param {import("./vehicleApplicabilityProfile.js").ApplicabilityProfile} profile
 * @param {{ engines: string[], unreadable: boolean }} named
 * @param {boolean} isSpecification
 */
function judgePlacement(engineScope, profile, named, isSpecification) {
  const scoped = engineScope && "value" in engineScope ? engineScope : null;
  const owner = classifyScope({ engine: engineScope ?? null, plant: null }, profile, { axes: ["engine"] }).verdict;
  const otherEngine = scoped && !scoped.exclude ? scoped.value : null;

  if (named.engines.length || named.unreadable) {
    // The claim's own words say which engine; the source must say the same.
    const agrees =
      !named.unreadable &&
      scoped &&
      !scoped.exclude &&
      named.engines.length === 1 &&
      named.engines[0] === scoped.value;
    const contradicts =
      scoped && (scoped.exclude ? named.engines.includes(scoped.value) : named.engines.some((code) => code !== scoped.value));

    if (contradicts) {
      return { verdict: "other_variant", detail: "claim_engine_contradicted", otherEngine };
    }
    if (!agrees && isSpecification) {
      return { verdict: "unresolved", detail: "claim_engine_not_stated", otherEngine: null };
    }
  }

  if (owner === "other_variant") {
    return { verdict: "other_variant", detail: "other_engine", otherEngine };
  }
  if (owner === "unresolved") {
    return {
      verdict: "unresolved",
      detail: scoped && !profile.engineCode ? "owner_engine_unknown" : "scope_unresolved",
      otherEngine: null,
    };
  }

  if (owner === "applies") {
    // The source either names the owner's engine or excludes another one
    // ("Except 2AZ-FE"). Either way the engine it applies to is the owner's;
    // an excluded code is reported as excluded, never as the match (PR #210
    // review 3: the response named 2AZ-FE as the engine "Except 2AZ-FE" fits).
    return {
      verdict: owner,
      detail: "",
      otherEngine: null,
      engine: profile.engineCode,
      excludedEngine: scoped?.exclude ? scoped.value : null,
    };
  }

  return { verdict: owner, detail: "", otherEngine: null, engine: null, excludedEngine: null };
}

/**
 * One statement placement: every distinct scope its quote covers. One scope is
 * judged as a figure's would be. Several are `unresolved` (`mixed_quote`), as
 * before -- but when one of them is another engine's, the quote prints that
 * engine's text and the statement is refused (PR #210 review 4), because
 * nothing says the claim came from the other part.
 */
function judgeStatementPlacement(scopes, profile, named) {
  const judged = scopes.map((scope) => judgePlacement(scope, profile, named, false));
  if (judged.length === 1) {
    return judged[0];
  }

  return {
    verdict: "unresolved",
    detail: "mixed_quote",
    otherEngine: null,
    engine: null,
    excludedEngine: null,
    refuseStatement: judged.some((placement) => placement.verdict === "other_variant"),
  };
}

/**
 * Judge one claim that every other evidence check already accepted.
 *
 * `positions` are the chunk offsets of each place the quote prints the claim's
 * figure (every placement of the quote, every matching printing in it);
 * `spans` are the quote's own placements, used for a claim with no figure. The
 * BEST placement decides -- a value both engines print verifies from the
 * owner's printing -- because each placement is the manual printing exactly the
 * quoted text there.
 *
 * @param {{
 *   claimText: string,
 *   chunkText: string,
 *   entryScope: import("./applicabilityScope.js").Scope | null,
 *   isSpecification: boolean,
 *   positions: number[],
 *   spans: Array<{ start: number, end: number }>,
 *   profile: import("./vehicleApplicabilityProfile.js").ApplicabilityProfile,
 * }} input
 * `engine` is the owner's engine when the verdict is `applies` (null
 * otherwise); `excludedEngine` is the engine the source excludes when it
 * applies by exclusion ("Except 2AZ-FE"), else null.
 *
 * @returns {{
 *   accept: boolean,
 *   verdict: "applies" | "not_stated" | "unresolved" | "other_variant",
 *   engine: string | null,
 *   excludedEngine: string | null,
 *   reason?: "wrong_variant" | "variant_unresolved",
 *   detail: string,
 *   otherEngine: string | null,
 * }}
 */
export function judgeClaimApplicability({ claimText, chunkText, entryScope, isSpecification, positions, spans, profile }) {
  const text = String(chunkText || "");
  const segments = scopeSegmentsForChunk(text, entryScope);
  const named = claimEngines(claimText);
  const placements = isSpecification
    ? positions.map((offset) => judgePlacement(scopeAt(segments, offset).engine, profile, named, true))
    : spans.map((span) => judgeStatementPlacement(spanEngineScopes(segments, text, span), profile, named));

  if (!placements.length) {
    // The figure could not be found in the chunk, so its scope is unknown.
    const unplaced = { verdict: /** @type {const} */ ("unresolved"), engine: null, excludedEngine: null, detail: "not_placed", otherEngine: null };
    return isSpecification
      ? { accept: false, ...unplaced, reason: "variant_unresolved" }
      : { accept: true, ...unplaced };
  }

  const best = placements.reduce((left, right) => (rankOf(right) < rankOf(left) ? right : left));

  const accept = isSpecification
    ? best.verdict === "applies" || best.verdict === "not_stated"
    : best.verdict !== "other_variant" && !best.refuseStatement;

  return {
    accept,
    verdict: /** @type {any} */ (best.verdict),
    engine: best.engine ?? null,
    excludedEngine: best.excludedEngine ?? null,
    ...(accept ? {} : { reason: best.verdict === "other_variant" ? "wrong_variant" : "variant_unresolved" }),
    detail: best.detail,
    otherEngine: best.otherEngine,
  };
}
