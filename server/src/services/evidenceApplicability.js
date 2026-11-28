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
  classifyScope,
  findScopeMarkers,
  resolveSegments,
  scopeAt,
} from "./applicabilityScope.js";

/** The stored scope is trusted only when it was computed by these rules. */
export const ENTRY_SCOPE_VERSION = APPLICABILITY_SCOPE_VERSION;

const AXIS_KINDS = new Set([
  "article_title",
  "diagram_title",
  "inline_for",
  "row_label",
  "link",
  "legend",
  "column_header",
  "unknown_code",
  "inherited_block",
]);

/**
 * One stored axis scope, or undefined when it is not one the tagger writes.
 *
 * @param {any} value
 * @returns {import("./applicabilityScope.js").AxisScope | undefined}
 */
function readAxis(value) {
  if (value === null) {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || !AXIS_KINDS.has(value.kind)) {
    return undefined;
  }
  if ("unresolved" in value) {
    return value.unresolved === true ? { unresolved: /** @type {true} */ (true), kind: value.kind } : undefined;
  }
  if (typeof value.value === "string" && value.value && typeof value.exclude === "boolean") {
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
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "unreadable", scope: null };
  }

  const engine = readAxis(parsed.engine ?? null);
  const plant = readAxis(parsed.plant ?? null);
  if (engine === undefined || plant === undefined) {
    return { status: "unreadable", scope: null };
  }

  return { status: "current", scope: { engine, plant } };
}

/**
 * The engines a claim names, read with the tagger's own rules: the account
 * header and the "1.8L (2ZR-FE)" vehicle designation name the car, not a
 * variant, and are not counted. An exclusion ("except 2AZ-FE") or a code the
 * tagger cannot read makes the claim's engine `unreadable`.
 *
 * @param {string} claimText
 * @returns {{ engines: string[], unreadable: boolean }}
 */
export function claimEngines(claimText) {
  const markers = findScopeMarkers(String(claimText || "")).filter((marker) => marker.axis === "engine");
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

/** Same scope on the engine axis? */
function sameEngineScope(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

/**
 * The engine scope of a quoted stretch: the one scope every segment it covers
 * shares, or unresolved when they differ.
 */
function spanEngineScope(segments, span) {
  const covered = segments.filter((segment) => segment.start < span.end && span.start < segment.end);
  const scopes = covered.length ? covered.map((segment) => segment.scope.engine) : [scopeAt(segments, span.start).engine];

  return scopes.every((scope) => sameEngineScope(scope, scopes[0])) ? scopes[0] : { unresolved: true, kind: "mixed_quote" };
}

const RANK = { applies: 0, not_stated: 1, unresolved: 2, other_variant: 3 };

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

  return { verdict: owner, detail: "", otherEngine: null, engine: owner === "applies" ? scoped?.value ?? null : null };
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
 * @returns {{
 *   accept: boolean,
 *   verdict: "applies" | "not_stated" | "unresolved" | "other_variant",
 *   engine: string | null,
 *   reason?: "wrong_variant" | "variant_unresolved",
 *   detail: string,
 *   otherEngine: string | null,
 * }}
 */
export function judgeClaimApplicability({ claimText, chunkText, entryScope, isSpecification, positions, spans, profile }) {
  const segments = scopeSegmentsForChunk(chunkText, entryScope);
  const named = claimEngines(claimText);
  const scopes = isSpecification
    ? positions.map((offset) => scopeAt(segments, offset).engine)
    : spans.map((span) => spanEngineScope(segments, span));

  if (!scopes.length) {
    // The figure could not be found in the chunk, so its scope is unknown.
    return isSpecification
      ? { accept: false, verdict: "unresolved", engine: null, reason: "variant_unresolved", detail: "not_placed", otherEngine: null }
      : { accept: true, verdict: "unresolved", engine: null, detail: "not_placed", otherEngine: null };
  }

  const best = scopes
    .map((scope) => judgePlacement(scope, profile, named, isSpecification))
    .reduce((left, right) => (RANK[right.verdict] < RANK[left.verdict] ? right : left));

  const accept = isSpecification
    ? best.verdict === "applies" || best.verdict === "not_stated"
    : best.verdict !== "other_variant";

  return {
    accept,
    verdict: /** @type {any} */ (best.verdict),
    engine: best.engine ?? null,
    ...(accept ? {} : { reason: best.verdict === "other_variant" ? "wrong_variant" : "variant_unresolved" }),
    detail: best.detail,
    otherEngine: best.otherEngine,
  };
}
