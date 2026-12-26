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
//   applies        a clear label scopes the figure to the owner's engine by name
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
// Two readings must agree. The tagger's is the first; the guard below
// (labelledEngineAt) re-reads the same labels cautiously and can only tighten
// it: another engine's text stays that engine's until a clear owner label, and
// a passing, negated, or exclusion-only mention is never a confirmation.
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
  findScopeResets,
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
 * The engines a claim names, read with the tagger's own rules: the account
 * header, and the owner's own engine written as the car's designation ("1.8L
 * (2ZR-FE)"), name the car, not a variant, and are not counted. "The owner's
 * own" is the SAVED engine, never an assumed one: with another engine saved, or
 * none, "1.8L (2ZR-FE)" is a claim about an engine nobody confirmed. Any other
 * code is counted, including one after "1.8L" (PR #210 review 2). An exclusion
 * ("except 2AZ-FE") or a code the tagger cannot read makes the claim's engine
 * `unreadable`.
 *
 * @param {string} claimText
 * @param {string | null} ownerEngine the saved engine code
 * @returns {{ engines: string[], unreadable: boolean }}
 */
export function claimEngines(claimText, ownerEngine) {
  const markers = findScopeMarkers(String(claimText || ""), { keepDesignations: true }).filter(
    (marker) =>
      marker.axis === "engine" && !(marker.designation && !marker.exclude && marker.value === ownerEngine)
  );
  const unreadable = markers.some((marker) => marker.kind === "unknown_code" || marker.exclude);
  const engines = [...new Set(markers.filter((marker) => marker.kind !== "unknown_code").map((marker) => marker.value))];

  // "The 2AZ engine" names one too, unless it shortens a code already counted.
  const known = [...engines, ownerEngine].map((code) => String(code).split("-")[0]);
  const short = shortCodesIn(String(claimText || "")).map((code) => code.value).filter((code) => !known.includes(code));

  return { engines: /** @type {string[]} */ ([...engines, ...new Set(short)]), unreadable };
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
  if (profile.engineCode && named.engines.some((code) => code !== profile.engineCode)) {
    // A statement about an engine that is not the saved one, on text naming
    // none. (A specification was refused above.)
    return { verdict: "unresolved", detail: "claim_engine_not_stated", otherEngine: null, refuseStatement: true };
  }

  if (owner === "unresolved") {
    return {
      verdict: "unresolved",
      detail: scoped && !profile.engineCode ? "owner_engine_unknown" : "scope_unresolved",
      otherEngine: null,
    };
  }

  if (owner === "applies" && scoped?.exclude) {
    // "Except 2AZ-FE" rules one engine out; it names nobody's engine, so it is
    // never the owner's confirmation (owner decision 2026-12-26).
    return { verdict: "not_stated", detail: "", otherEngine: null, engine: null, excludedEngine: scoped.value };
  }
  if (owner === "applies") {
    return { verdict: owner, detail: "", otherEngine: null, engine: profile.engineCode, excludedEngine: null };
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

// ---------------------------------------------------------------------------
// The cautious reading (owner's rule, 2026-12-26)
// ---------------------------------------------------------------------------
//
// The tagger reads "(2ZR-FE)" or "2ZR-FE:" as a label wherever it stands, so a
// passing reference inside a 2AZ-FE row -- "Use the same tool (2ZR-FE).", "Not
// for 2ZR-FE:" -- handed the rest of the row to the owner (PR #210's second
// review). Listing every such wording cannot end. This reading asks for
// evidence instead: the owner's engine must be named by a title, by a "(for X)"
// closing a heading, or by a row label, and a row label or any other "(for X)"
// speaks only for its own sentence.

const NEGATION_BEFORE =
  /\b(?:not?|non|never|cannot|except|without|w\/o|excluding|excludes?|exclusion|exception|other\s+than|unlike|lacking|prohibited)\b[^.;|]*$/i;
const UNIT =
  "(?:mm|cm|in\\.?|L|liters?|qts?\\.?|V|\\u03a9|\\u2126|N\\s?[*\\u00b7]?\\s?m|kgf\\s?\\*?\\s?cm|(?:ft|in)\\.?\\s?[*-]?\\s?lbf?s?\\.?|psi|kPa|rpm|\\u00b0\\s?[CF])";
// What may stand before a row label: a sentence or cell end, or a figure with
// or without its unit. Not nothing: a label at the very start of a chunk may
// have lost an "Except" to the cut.
const ROW_LABEL_BEFORE = new RegExp(`(?:[.;|)>]|\\d\\s*${UNIT}?)\\s*$`);
const ROW_LABEL_AFTER = /^\s*(?:(?:[Ee]ngines?|ENGINES?|[Mm]odels?|MODELS?)\s*)?(?::|\d|[A-Z][a-z])/;
// "For 2ZR-FE:" and "- 2ZR-FE:" open a row too, but only with the colon.
const LED_LABEL_BEFORE = new RegExp(`(?:[.;|)>]|\\d\\s*${UNIT}?)\\s*(?:For|[-\\u2022])\\s*$`);
const LABEL_COLON = /^\s*(?:engines?|models?)?\s*\)?\s*:/i;
// "(for X)" closing a printed heading: "1. REMOVE COVER (for X)", "INSTALL
// COMPRESSOR ASSEMBLY (for X)". After any other words it is part of a sentence.
const HEADING_BEFORE = /(?:\b\d{1,3}\.\s+[A-Z]{2,}|\b[A-Z]{2,}[A-Z/-]*\s+[A-Z]{2,}[A-Z/-]*)\s*\(\s*for\s*$/;
// The same heading naming another engine counts with or without the "for".
const OTHER_HEADING_BEFORE = /\b[A-Z]{2,}[A-Z/-]*\s+[A-Z]{2,}[A-Z/-]*\s*\(\s*(?:for\s*)?$/;
const NUMBERED_HEADING_BEFORE = /\b\d{1,3}\.\s+[A-Z][A-Z\s/-]*\(\s*(?:for\s*)?$/;
// The owner's title must read as one: a title in parentheses is followed by the
// article's first capitalized heading or step, and a diagram title opens with
// the code. "Use the same tool (2ZR-FE)." after a breadcrumb is neither.
const ARTICLE_TITLE_AFTER = /^\s*\)\s*(?:$|\d{1,3}\.\s|[A-Z]{3,}|Locations:|Vehicle\s*>)/;
const DIAGRAM_TITLE_BEFORE = /<\s*(?:for\s+)?$/i;
const DIAGRAM_TITLE_AFTER = /^[^>]*>\s*(?:$|[A-Z0-9(<])/;
// Two readings of where a sentence ends, each the safe one for its use. An
// owner's label speaks for as little as possible; a label after a figure is
// looked for past the period of an abbreviated unit ("0.08 in. (for 2AZ-FE)").
const SENTENCE_END = /[.;](?=\s+[A-Z0-9(<*])/;
const LONG_SENTENCE_END = /\.(?=\s+[A-Z0-9(<*])|;(?=\s+[A-Z(<])/g;
const ABBREVIATION_BEFORE = /\b(?:in|ft|lbs?|lbf|qts?|gal|oz|pt|imp|U\.S|no|approx|max|min)$/i;
// A label after text is closed when only lower-case words follow it up to a mark.
const CLOSED_LABEL_AFTER = /^[^.;,:A-Z\d]{0,40}(?:[.;,]|$)/;
const COMPARISON_BEFORE = /\b(?:the|a|an|as|than|like|both|same|other)\s+$/i;
// What starts a new row, part, or heading between a figure and a label: a
// capitalized word, or two in capitals. A qualifier ("BTDC", "A/T") is neither.
const NEW_ITEM = /\b(?!(?:Imp|Qts?|Lbs?|Ft|Nm)\b)[A-Z][a-z]{2,}|\b[A-Z]{3,}\s+[A-Z]{3,}/;
const LABEL_WORDS_BEFORE_FIGURE = /^\s*(?:engines?|models?)?\s*[):]*\s*$/i;

// The manuals sometimes shorten a code to its family ("2AZ:"), which the tagger
// does not read. Only ever used AGAINST a claim, never to confirm one.
const SHORT_CODES = [...new Set(KNOWN_ENGINE_CODES.map((code) => code.split("-")[0]))];
const SHORT_CODE_TEXT = new RegExp(`\\b(${SHORT_CODES.join("|")})\\b(?!\\s?-?\\s?F)`, "g");

// An engine code is not, by itself, text a claim could come from.
const ENGINE_CODE_TEXT = /\b[1-9][A-Z]{2}\s?-?\s?[A-Z]{2,3}\b/g;

const OTHERS_ROW = /\bOthers?(?=\s*:)/g;

const isTitle = (kind) => kind === "article_title" || kind === "diagram_title";
const shortCodesIn = (text) =>
  [...text.matchAll(SHORT_CODE_TEXT)].map((match) => ({
    kind: "short_code",
    value: match[1],
    exclude: false,
    start: match.index,
    end: match.index + match[0].length,
  }));

/**
 * Every engine named in the text for the cautious reading, in order; links name
 * none. An "Others:" row beside an engine's row is every engine but that one,
 * which this reading does not work out, so it counts as another engine's.
 */
function engineMarkersIn(text, ownerEngine) {
  const own = String(ownerEngine).split("-")[0];
  const tagged = findScopeMarkers(text).filter((marker) => marker.axis === "engine");
  const short = shortCodesIn(text).filter(
    (code) => code.value !== own && !tagged.some((marker) => code.start < marker.end && marker.start < code.end)
  );
  const named = [...tagged.filter((marker) => marker.kind !== "link"), ...short];
  const others = named.length
    ? [...text.matchAll(OTHERS_ROW)].map((match) => ({
        kind: "others_row",
        value: "others",
        exclude: false,
        start: match.index,
        end: match.index + match[0].length,
      }))
    : [];

  return [...named, ...others].sort((left, right) => left.start - right.start);
}

const isNegated = (text, marker) =>
  marker.exclude || NEGATION_BEFORE.test(text.slice(Math.max(0, marker.start - 60), marker.start));
/** Whether a label rules the owner's engine out: another's, or "not for" the owner's. */
const isAgainstOwner = (value, negated, ownerEngine) => (value === ownerEngine ? negated : !negated);

/** Offset where the sentence holding `from` ends, by the shorter reading. */
function sentenceEnd(text, from) {
  const end = text.slice(from).search(SENTENCE_END);
  return end < 0 ? text.length : from + end;
}

/** The same by the longer reading: not at an abbreviation, nor inside parentheses. */
function longSentenceEnd(text, from) {
  for (const { index } of text.slice(from).matchAll(LONG_SENTENCE_END)) {
    const before = text.slice(from, from + index);
    if (!ABBREVIATION_BEFORE.test(before.slice(-8)) && openParenthesis(before) < 0) {
      return from + index;
    }
  }
  return text.length;
}

/** Where the last "(" still open at the end of the text is, or -1. */
function openParenthesis(text) {
  const open = text.lastIndexOf("(");
  return open > text.lastIndexOf(")") ? open : -1;
}

/** Offset where the sentence holding `at` starts, by the longer reading. */
function sentenceStart(text, at) {
  let start = 0;
  for (let end = longSentenceEnd(text, 0); end < at; end = longSentenceEnd(text, start)) {
    start = end + 1;
  }
  return start;
}

const isHeading = (text, marker) =>
  isTitle(marker.kind) || HEADING_BEFORE.test(text.slice(Math.max(0, marker.start - 60), marker.start));

/**
 * Whether the sentence at an offset prints its labels AFTER its figures ("37
 * N*m 2ZR-FE Oil drain plug 40 N*m 2AZ-FE"): a figure comes before its first
 * label. A title or heading is not one of its labels, and a label with a colon
 * opens what follows it, whatever stands before.
 */
function labelsFollowFigures({ text, markers }, at) {
  const headings = markers.filter((marker) => marker.end <= at && isHeading(text, marker));
  const start = Math.max(sentenceStart(text, at), headings.length ? headings[headings.length - 1].end : 0);
  const first = markers.find((marker) => marker.start >= start && marker.kind !== "diagram_title");

  return Boolean(first) && !LABEL_COLON.test(text.slice(first.end, first.end + 24)) && /\d/.test(text.slice(start, first.start));
}

/**
 * How far a marker naming the owner's engine speaks for the text after it:
 * a "title", a whole "block", its own "sentence", or not at all.
 *
 * @returns {"title" | "block" | "sentence" | null}
 */
function ownerLabelReach(page, marker) {
  const { text } = page;
  const before = text.slice(Math.max(0, marker.start - 60), marker.start);
  const after = text.slice(marker.end, marker.end + 24);
  const colon = LABEL_COLON.test(after);

  if (marker.kind === "article_title") {
    return ARTICLE_TITLE_AFTER.test(after) ? "title" : null;
  }
  if (marker.kind === "diagram_title") {
    return DIAGRAM_TITLE_BEFORE.test(before) && DIAGRAM_TITLE_AFTER.test(after) ? "title" : null;
  }
  if (marker.kind === "inline_for" && HEADING_BEFORE.test(before)) {
    return "block";
  }
  if (!colon && labelsFollowFigures(page, marker.start)) {
    return null;
  }
  if (marker.kind === "inline_for") {
    return "sentence";
  }
  if (marker.kind === "row_label" && ((ROW_LABEL_BEFORE.test(before) && ROW_LABEL_AFTER.test(after)) || (colon && LED_LABEL_BEFORE.test(before)))) {
    return "sentence";
  }
  return null;
}

/**
 * Whose text an offset is in, read cautiously: "other" once any label, title,
 * or mention names another engine or rules the owner's out, "owner" only under
 * a clear label for the owner's, null when nothing says.
 *
 * Another engine's title holds until the next title or article; an unnumbered
 * heading "(for X)", through its numbered steps; any other label, until a
 * numbered step, a title, or a heading for the owner's engine.
 *
 * @returns {"other" | "owner" | null}
 */
function labelledEngineAt(page, offset) {
  const { text, entryScope, ownerEngine, markers, resets } = page;
  /** @type {"other" | "owner" | null} */
  let title = null;
  /** @type {"other" | null} */
  let section = null;
  /** @type {"other" | "owner" | null} */
  let block = null;
  let sentence = -1;

  // A stored row or block for the owner's engine is not a confirmation here:
  // its label, and whatever stood before it, is on text this chunk cannot show.
  const entry = entryScope?.engine;
  if (entry && "value" in entry) {
    const against = isAgainstOwner(entry.value, entry.exclude, ownerEngine);
    if (isTitle(entry.kind)) {
      title = against ? "other" : entry.exclude ? null : "owner";
    } else if (against) {
      block = "other";
    }
  }

  const events = [
    ...resets.map((reset) => ({ ...reset, marker: null })),
    ...markers.map((marker) => ({ at: marker.start, article: false, marker })),
  ].sort((left, right) => left.at - right.at);

  for (const { at, article, marker } of events) {
    if (at > offset) {
      break;
    }
    sentence = -1;
    if (!marker) {
      block = null;
      section = article ? null : section;
      title = article ? null : title;
    } else if (isAgainstOwner(marker.value, isNegated(text, marker), ownerEngine)) {
      const before = text.slice(Math.max(0, marker.start - 60), marker.start);
      block = "other";
      title = isTitle(marker.kind) ? "other" : title;
      section = OTHER_HEADING_BEFORE.test(before) && !NUMBERED_HEADING_BEFORE.test(before) ? "other" : section;
    } else if (marker.value === ownerEngine) {
      const reach = ownerLabelReach(page, marker);
      // A breadcrumb's title comes before any row in its article.
      if (reach === "title" && !(marker.kind === "article_title" && block === "other")) {
        title = "owner";
        section = null;
        block = null;
      } else if (reach === "block") {
        section = null;
        block = "owner";
      } else if (reach === "sentence") {
        sentence = sentenceEnd(text, marker.end);
      }
    }
  }

  if (title === "other") {
    return "other";
  }
  return offset <= sentence ? "owner" : block || section || title;
}

/**
 * How a label stands to the figure or instruction `between` starts after:
 * "wrapped" as its own ("(for X)", "(Models with X)", "for X"), "bare", or null
 * when a new row, part, or heading starts first.
 */
function labelAfter(between) {
  const open = openParenthesis(between);
  const plain = (open < 0 ? between : between.slice(0, open)).replace(/\([^()]*\)/g, " ");

  if (NEW_ITEM.test(plain)) {
    return null;
  }
  return open >= 0 || /(?<!\b(?:as|than|like)\s+)\b(?:for|on|with)\s+(?:the\s+)?$/.test(between) ? "wrapped" : "bare";
}

/**
 * Whether a label printed after the figure at `offset` names that figure's
 * engine and rules the owner's out: "40 N*m (30 ft.*lbf) (for 2AZ-FE)". A
 * "(for X)" there is the figure's own, whatever title, heading, or row the
 * figure is under -- unless an owner's label stands directly before the figure
 * ("(for 2ZR-FE) 25 N*m (for 2AZ-FE) 25 N*m"). A bare code may open the next
 * row instead, so it counts only where it is closed there or the sentence
 * prints its labels after its figures.
 */
function ruledOutAfterFigure(page, offset) {
  const { text, ownerEngine, markers } = page;
  const next = markers.find((marker) => marker.start > offset);
  const label = next ? labelAfter(text.slice(offset, next.start)) : null;

  if (
    !next ||
    next.kind === "diagram_title" ||
    next.start > longSentenceEnd(text, offset) ||
    !isAgainstOwner(next.value, isNegated(text, next), ownerEngine) ||
    LABEL_COLON.test(text.slice(next.end, next.end + 24)) ||
    !label
  ) {
    return false;
  }

  const previous = markers.filter((marker) => marker.end <= offset).pop();
  if (previous && !isAgainstOwner(previous.value, isNegated(text, previous), ownerEngine) && LABEL_WORDS_BEFORE_FIGURE.test(text.slice(previous.end, offset))) {
    return false;
  }

  return (
    label === "wrapped" ||
    CLOSED_LABEL_AFTER.test(text.slice(next.end, next.end + 60)) ||
    labelsFollowFigures(page, offset)
  );
}

/**
 * Whether a label printed after an instruction the quote holds rules the
 * owner's engine out: "... (for 2AZ-FE)", or a bare code closing it, unless the
 * code is only compared with ("as on the 2AZ-FE.").
 */
function ruledOutAfterStatement({ text, ownerEngine, markers }, span) {
  const end = longSentenceEnd(text, span.end - 1);

  return markers.some((marker) => {
    if (
      marker.start <= span.start ||
      marker.start > end ||
      marker.kind === "diagram_title" ||
      !isAgainstOwner(marker.value, isNegated(text, marker), ownerEngine) ||
      HEADING_BEFORE.test(text.slice(Math.max(0, marker.start - 60), marker.start)) ||
      LABEL_COLON.test(text.slice(marker.end, marker.end + 24))
    ) {
      return false;
    }
    const from = Math.max(sentenceStart(text, marker.start), span.start);
    const before = text.slice(from, marker.start);
    const label = labelAfter(text.slice(Math.min(Math.max(from, span.end), marker.start), marker.start));
    const wrapped = label === "wrapped" || (label && labelAfter(before.slice(-20)) === "wrapped");
    const closing = CLOSED_LABEL_AFTER.test(text.slice(marker.end, marker.end + 60)) && !COMPARISON_BEFORE.test(before);

    return hasContent(before) && Boolean(label) && (Boolean(wrapped) || closing);
  });
}

/** Whose text a quoted statement is in: every part of it that says something must agree. */
function labelledEngineOver(page, span) {
  const { text, markers, resets } = page;
  if (ruledOutAfterStatement(page, span)) {
    return "other";
  }

  const boundaries = [...markers.map((marker) => marker.end), ...resets.map((reset) => reset.at)].filter(
    (at) => at > span.start && at < span.end
  );
  const starts = [span.start, ...boundaries.sort((left, right) => left - right)];
  const read = starts
    .filter((start, index) => hasContent(text.slice(start, starts[index + 1] ?? span.end).replace(ENGINE_CODE_TEXT, " ")))
    .map((start) => labelledEngineAt(page, start));

  if (read.includes("other")) {
    return "other";
  }
  return read.length && read.every((engine) => engine === "owner") ? "owner" : null;
}

/**
 * Tighten one placement with the cautious reading. A placement the tagger
 * already refuses keeps its own reason; nothing refused is ever accepted here.
 */
function tighten(placement, labelled, isSpecification) {
  const refused =
    placement.verdict === "other_variant" ||
    placement.refuseStatement ||
    (isSpecification && placement.verdict === "unresolved");

  if (labelled === "other" && !refused) {
    return { verdict: "other_variant", detail: "other_engine_in_force", otherEngine: null, engine: null, excludedEngine: null };
  }
  if (placement.verdict === "applies" && labelled !== "owner") {
    return { ...placement, verdict: "not_stated", engine: null };
  }
  return placement;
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
 * otherwise); `excludedEngine` is the engine the source rules out when that is
 * all it says ("Except 2AZ-FE", verdict `not_stated`), else null.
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
  const named = claimEngines(claimText, profile.engineCode);
  // With no saved engine nothing can apply, and judgePlacement already refuses
  // a figure scoped to any engine, so there is nothing to tighten.
  const ownerEngine = profile.engineCode;
  const page = ownerEngine
    ? { text, entryScope, ownerEngine, markers: engineMarkersIn(text, ownerEngine), resets: findScopeResets(text) }
    : null;
  const placements = isSpecification
    ? positions.map((offset) =>
        tighten(
          judgePlacement(scopeAt(segments, offset).engine, profile, named, true),
          !page ? null : ruledOutAfterFigure(page, offset) ? "other" : labelledEngineAt(page, offset),
          true
        )
      )
    : spans.map((span) =>
        tighten(
          judgeStatementPlacement(spanEngineScopes(segments, text, span), profile, named),
          page ? labelledEngineOver(page, span) : null,
          false
        )
      );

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
