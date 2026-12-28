// Applicability scope tagger (N5, docs/n5-applicability-design.md §6).
//
// The manuals print some specifications per engine or build plant, often in one
// table: a 2ZR-FE row and a 2AZ-FE row two lines apart. This module reads, from
// text alone, which variant each stretch of a page is scoped to, so a figure can
// later be judged against the owner's vehicle profile.
//
// It CLASSIFIES ONLY. Nothing here filters retrieval or rejects a claim. Since
// N5 P3 the Ask verifier's last step (the applicability check) reads these
// scopes to refuse another engine's figure; retrieval (P4) and the Repair
// Planner (P6) still do not. applicabilityNotEnforced.test.js fails if any other
// module starts importing this one without that deliberate change.
//
// Fail-closed by construction. Where the text is ambiguous -- a legend, two codes
// side by side, a code nobody has seen in this corpus -- the region is marked
// UNRESOLVED rather than guessed, and the account header that ALLDATA prints on
// every article ("…Corolla L4-1.8L (2ZR-FE)") is never read as evidence: it
// names the owner's account, not what the article covers (780 documents mention
// 2ZR-FE only there).
//
// Pure leaf: imports only the chunk geometry leaf.

import {
  CHUNK_WORD_SIZE,
  CHUNK_WORD_STEP,
  chunkStartWordIndex,
  normalizeChunkWords,
} from "./chunkGeometry.js";

/** Bump when a rule changes, so persisted scopes (P2) can be recomputed. */
// scope-v2 (2026-11-29, PR #210 review): an engine named in passing is a
// "mention", not a row label, so a scope stored under v1 rules is stale.
// scope-v3 (2026-12-28): a code opening an all-capitals article title is that
// article's title, not a row label.
export const APPLICABILITY_SCOPE_VERSION = "scope-v3";

/** Engine codes measured in this corpus. Any other code-shaped token is unknown. */
export const KNOWN_ENGINE_CODES = Object.freeze([
  "2ZR-FE",
  "2AZ-FE",
  "1NZ-FE",
  "1NR-FE",
  "1AR-FE",
  "2AR-FE",
  "1UR-FE",
  "3UR-FE",
]);

/** Plants the manuals name. TMMT is real in the corpus and is never an owner plant. */
export const PLANT_VALUES = Object.freeze(["TMC", "NUMMI", "TMMC", "TMMT"]);

/**
 * @typedef {"article_title"|"diagram_title"|"inline_for"|"row_label"|"mention"|"link"|"legend"|"column_header"|"unknown_code"|"inherited_block"|"mixed_quote"} MarkerKind
 * @typedef {{ axis: "engine"|"plant", kind: MarkerKind, value: string|null, exclude: boolean, start: number, end: number, designation?: boolean }} ScopeMarker
 * @typedef {null | { value: string, exclude: boolean, kind: MarkerKind } | { unresolved: true, kind: MarkerKind }} AxisScope
 * @typedef {{ engine: AxisScope, plant: AxisScope }} Scope
 * @typedef {{ start: number, end: number, scope: Scope }} ScopeSegment
 */

/** @type {Readonly<Scope>} */
export const EMPTY_SCOPE = Object.freeze({ engine: null, plant: null });

const AXES = /** @type {const} */ (["engine", "plant"]);
const BASE_KINDS = new Set(["article_title", "diagram_title"]);
const OVERLAY_KINDS = new Set(["inline_for", "row_label"]);
const UNRESOLVED_KINDS = new Set(["legend", "column_header", "unknown_code"]);
// "6. INSTALL ..." -- a new numbered step ends the step-local (for X) scope.
const NUMBERED_STEP = /(?:^|\s)\d{1,3}\.\s+[A-Z]{2,}/g;
// "... 81 mm* * for vehicle height for Mexico, add 15 mm" -- a standalone
// asterisk opening a sentence is a table footnote. It speaks for the whole
// table, not for the row printed just above it, so it ends that row's scope.
// A value's own asterisk ("81 mm*") and a legend key ("* 2: 2AZ-FE") are not
// footnotes. Found by the blind label check, where the 2AZ-FE row's scope ran
// on into a footnote that covers both engines. Two lowercase words are
// required, because OCR'd diagrams scatter asterisks before junk like "oo Plat".
const TABLE_FOOTNOTE = /(?:^|\s)\*+\s+[a-z]{2,}\s+[a-z]{2,}/g;

// Unicode hyphens and dashes read as "-". One character each, so offsets survive.
const DASHES = /[‐‑‒–—−]/g;
/**
 * The ALLDATA account header, in any spelling seen or plausible: spacing, case,
 * "1,8L", a dash or none, a missing ")". Matched AFTER dash normalization. It
 * names the account's vehicle, never what the article covers (final review C1:
 * an exact-spelling pattern let a variant header count as 2ZR-FE evidence).
 */
export const ACCOUNT_HEADER_PATTERN =
  /Corolla\s+L4\s*-?\s*1\s*[.,]\s*8\s*L\s*\(\s*2\s*Z\s*R\s*-?\s*F\s*E\s*\)?/gi;
// Backstop for an engine designation outside a full header: "1.8L (2ZR-FE)" names
// the vehicle, so a code right after "1.8L (" is never evidence.
const DESIGNATION_PREFIX = /1\s*[.,]\s*8\s*L\s*\(?\s*$/i;
const ENGINE_TOKEN = /\b([1-9][A-Z]{2})\s?-?\s?(FE|FXE|FAE|FSE|FKS|GE|GZE)\b/g;
// OCR swaps letters and digits ("2A2-FE"). With the hyphen required, a code-
// shaped token the strict pattern cannot read is still seen -- as unknown.
const OCR_ENGINE_TOKEN = /\b([0-9][A-Z0-9]{2})\s?-\s?(FE|FXE|FAE|FSE|FKS|GE|GZE)\b/g;
// Anything else code-shaped -- lowercase, spaced, glued to "for", a Z read for a 2
// -- is a SUSPECT code: it closes the block before it and resolves to nothing
// (final review I1: unread spellings let a 2ZR-FE block run on into 2AZ-FE text).
// It may not start inside a word ("MX2ZR-FE" is a part label), except right after
// "for" ("(for2AZ-FE)").
const SUSPECT_ENGINE_TOKEN =
  /(?:(?<![A-Za-z0-9])|(?<=for))([0-9]\s?[A-Z0-9]{2}|Z[A-Z][A-Z0-9])\s*-?\s*F\s?E\b/gi;
// "except 2ZR-FE", "w/o 2ZR-FE", "without 2ZR-FE": the code is EXCLUDED (review I3).
const ENGINE_EXCLUSION_PREFIX = /\b(?:except|w\/o|without|other\s+than)\s*(?:for\s+)?\(?\s*$/i;
// A row label is a code in a LABEL position (PR #210 review 1: "Use the same
// tool as the 2ZR-FE" was read as a 2ZR-FE row, so the 2AZ-FE row's next figure
// verified as the owner's). Right after "for" or "w/" it opens a label; after an
// article or a comparison word it is a passing reference; otherwise it is a
// label when followed -- past an optional "engine"/"models"/"type" word -- by a
// colon, a figure, or a capitalized word ("2AZ-FE engine:", "2AZ-FE 96 mm",
// "2AZ-FE ENGINE CONTROL", "2AZ-FE Oil drain plug"). Anything else is a mention.
const LABEL_PREFIX = /(?:\bfor|\bw\/)\s*$/i;
const MENTION_PREFIX = /\b(?:the|a|an|as|than|like|unlike|both|same|other)\s+$/i;
const LABEL_SUFFIX =
  /^(?:\s*(?:[Ee]ngines?|ENGINES?|[Mm]odels?|MODELS?|[Tt]ype|TYPE|[Vv]ehicles?|VEHICLES?))?(?:\s*:|\s+\d|\s+[A-Z])/;
// Two engines' labels with no figure between them, this close, are a header row.
const COLUMN_HEADER_MAX_GAP = 40;
const EXCEPT_PLANT_TOKEN = /\bExcept[\s_]+TMC[\s_]+Made\b/gi;
const PLANT_TOKEN = /\b(TMC|TMMT|NUMMI|TMMC)[\s_]+Made\b/gi;
/**
 * What follows a code that opens an all-capitals article title: "ENGINE
 * CONTROL: SFI SYSTEM", or one word and two more parts, "LUBRICATION: OIL
 * FILTER: REPLACEMENT". One word and one colon ("NOTICE: Take") is not enough.
 */
export const CAPITALS_TITLE_AFTER =
  /^\s+(?:[A-Z]{3,}\s+[A-Z]{3,}[A-Z\s/-]*:\s*[A-Z]{3,}|[A-Z]{3,}:\s*[A-Z]{3,}[A-Z\s/-]*:\s*[A-Z]{3,})/;
const ARTICLE_START = /\bVehicle\s*>/g;
const ARTICLE_TERMINATORS = ["Locations:", " NOTICE", " CAUTION", " HINT"];
const ARTICLE_MAX_LENGTH = 250;
const ARTICLE_MODEL_YEAR_TAG = /\b\d{4}\s+MY\s+Corolla\b/;
const DIAGRAM_GROUP = /<[^<>]{1,80}>/g;
const BRACKET_GROUP = /\[[^[\]]{0,200}\]/g;

function normalizeDashes(text) {
  return String(text || "").replace(DASHES, "-");
}

/**
 * Normalize dashes and replace every ALLDATA account header with spaces of the
 * same length, so every offset still points at the same character.
 *
 * @param {string} text
 * @returns {string}
 */
export function blankAccountHeader(text) {
  return normalizeDashes(text).replace(ACCOUNT_HEADER_PATTERN, (match) => " ".repeat(match.length));
}

/** Whether a text carries the account header, in any spelling. */
export function hasAccountHeader(text) {
  return new RegExp(ACCOUNT_HEADER_PATTERN.source, "i").test(normalizeDashes(text));
}


function rangesOf(pattern, text) {
  return [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function articleSpans(text) {
  return [...text.matchAll(ARTICLE_START)].map((match) => {
    const start = match.index;
    let end = Math.min(text.length, start + ARTICLE_MAX_LENGTH);
    let closed = false;

    for (const terminator of ARTICLE_TERMINATORS) {
      const at = text.indexOf(terminator, start);
      if (at !== -1 && at < end) {
        end = at;
        closed = true;
      }
    }
    // ALLDATA titles end at their model-year tag ("; 2009 MY Corolla [12/2007 - ]")
    // or, at the latest, where the first numbered step begins the body.
    const window = text.slice(start, end);
    for (const pattern of [ARTICLE_MODEL_YEAR_TAG, NUMBERED_STEP]) {
      const found = new RegExp(pattern.source).exec(window);
      if (found && found.index > 0 && start + found.index < end) {
        end = start + found.index;
        closed = true;
      }
    }

    return { start, end, closed };
  });
}

const within = (ranges, start, end) =>
  ranges.some((range) => start >= range.start && end <= range.end);
const containing = (ranges, start, end) =>
  ranges.find((range) => start >= range.start && end <= range.end);

function isParenthesized(text, start, end) {
  return /\(\s*$/.test(text.slice(Math.max(0, start - 3), start)) && /^\s*\)/.test(text.slice(end, end + 3));
}

/** Whether an engine code sits where a row label would (see LABEL_SUFFIX). */
function isLabelPosition(text, start, end, exclude) {
  const before = text.slice(Math.max(0, start - 12), start);
  if (exclude || isParenthesized(text, start, end) || LABEL_PREFIX.test(before)) {
    return true;
  }
  if (MENTION_PREFIX.test(before)) {
    return false;
  }
  return LABEL_SUFFIX.test(text.slice(end, end + 24));
}

function plantTokens(text) {
  const excepts = [...text.matchAll(EXCEPT_PLANT_TOKEN)].map((match) => ({
    value: "TMC",
    exclude: true,
    start: match.index,
    end: match.index + match[0].length,
  }));
  const plain = [...text.matchAll(PLANT_TOKEN)]
    .map((match) => ({
      value: match[1].toUpperCase(),
      exclude: false,
      start: match.index,
      end: match.index + match[0].length,
    }))
    .filter((token) => !excepts.some((except) => token.start >= except.start && token.end <= except.end));

  return [...excepts, ...plain];
}

/**
 * Find every engine and plant scope marker in a piece of text, in order. The
 * account header is blanked first and yields nothing.
 *
 * A code right after "1.8L (" names the vehicle and is skipped -- unless
 * `keepDesignations` is set, which keeps it, marked `designation: true`. The
 * manual's text never needs that; a CLAIM does, because "1.8L (2AZ-FE)" in a
 * claim names another engine (PR #210 review 2), and only the caller knows
 * which designation is the car's own.
 *
 * @param {string} text
 * @param {{ keepDesignations?: boolean }} [options]
 * @returns {ScopeMarker[]}
 */
export function findScopeMarkers(text, { keepDesignations = false } = {}) {
  const blanked = blankAccountHeader(text);
  const articles = articleSpans(blanked);
  const diagrams = rangesOf(DIAGRAM_GROUP, blanked);
  const brackets = rangesOf(BRACKET_GROUP, blanked);

  const overlaps = (left, right) =>
    left.index < right.index + right[0].length && right.index < left.index + left[0].length;
  const strictTokens = [...blanked.matchAll(ENGINE_TOKEN)];
  const ocrTokens = [...blanked.matchAll(OCR_ENGINE_TOKEN)].filter(
    (ocr) => !strictTokens.some((strict) => overlaps(ocr, strict))
  );
  const readTokens = [...strictTokens, ...ocrTokens];
  const suspectTokens = [...blanked.matchAll(SUSPECT_ENGINE_TOKEN)]
    .filter((suspect) => !readTokens.some((read) => overlaps(suspect, read)))
    .map((suspect) => ({ suspect, value: `${suspect[1].replace(/\s+/g, "").toUpperCase()}-FE` }));
  const engineTokens = [
    ...readTokens.map((match) => ({ match, value: `${match[1]}-${match[2]}`, suspect: false })),
    ...suspectTokens.map(({ suspect, value }) => ({ match: suspect, value, suspect: true })),
  ]
    // "...1.8L (2ZR-FE)" outside a full header still names the vehicle.
    .map((token) => ({
      ...token,
      designation: DESIGNATION_PREFIX.test(blanked.slice(Math.max(0, token.match.index - 14), token.match.index)),
    }))
    .filter(({ designation }) => keepDesignations || !designation)
    .sort((left, right) => left.match.index - right.match.index);

  /** @type {ScopeMarker[]} */
  const engineMarkers = engineTokens.map(({ match, value, suspect, designation }) => {
    const start = match.index;
    const end = start + match[0].length;
    const before = blanked.slice(Math.max(0, start - 20), start);
    const after = blanked.slice(end, end + 4);
    const inlineFor = /\(\s*for\s*$/i.test(before) && /^\s*\)/.test(after);
    const exclude = ENGINE_EXCLUSION_PREFIX.test(before);
    const article = containing(articles, start, end);

    /** @type {MarkerKind} */
    let kind = "row_label";
    if (suspect || !KNOWN_ENGINE_CODES.includes(value)) {
      kind = "unknown_code";
    } else if (within(diagrams, start, end)) {
      kind = "diagram_title";
    } else if (
      article &&
      (isParenthesized(blanked, start, end) || (inlineFor && article.closed))
    ) {
      // "Inspection (for 2AZ-FE) HINT:" scopes the whole article -- but only when
      // the title visibly ends; in an unterminated span a (for X) may be body
      // text, and promoting it would carry one block's engine to every later
      // page (final review C2).
      kind = "article_title";
    } else if (inlineFor) {
      kind = "inline_for";
    } else if (/\*\s*\d+\s*:\s*$/.test(before)) {
      kind = "legend";
    } else if (/^\s*\[/.test(after) || within(brackets, start, end)) {
      kind = "link";
    } else if (!isLabelPosition(blanked, start, end, exclude)) {
      kind = "mention";
    }

    return { axis: "engine", kind, value, exclude, start, end, ...(designation ? { designation: true } : {}) };
  });

  // Two different engines' labels or blocks with no figure between them are a
  // header row: the values that follow cannot be paired with either (final
  // review I2 widened this from adjacent row labels).
  // A mention pairs too: "for the 2ZR-FE and 2AZ-FE 92 96" is still a header.
  const pairable = new Set(["row_label", "mention", "inline_for", "column_header"]);
  for (let index = 0; index + 1 < engineMarkers.length; index += 1) {
    const left = engineMarkers[index];
    const right = engineMarkers[index + 1];
    const gap = blanked.slice(left.end, right.start);

    if (
      pairable.has(left.kind) &&
      pairable.has(right.kind) &&
      `${left.value}|${left.exclude}` !== `${right.value}|${right.exclude}` &&
      gap.length <= COLUMN_HEADER_MAX_GAP &&
      !/\d/.test(gap)
    ) {
      left.kind = "column_header";
      right.kind = "column_header";
    }
  }

  // "Vehicle > ... Replacement 2ZR-FE LUBRICATION: OIL FILTER: REPLACEMENT;"
  // The first code in an article's breadcrumb, opening an all-capitals title, is
  // the article's own title. As a row label it ended at step 1, which left the
  // owner's later figures unresolved and another engine's unlabelled.
  for (const article of articles) {
    const first = engineMarkers.find((marker) => marker.start >= article.start);
    if (
      first?.kind === "row_label" &&
      !first.exclude &&
      first.end <= article.end &&
      !/[.;]\s/.test(blanked.slice(article.start, first.start)) &&
      CAPITALS_TITLE_AFTER.test(blanked.slice(first.end, first.end + 80))
    ) {
      first.kind = "article_title";
    }
  }

  /** @type {ScopeMarker[]} */
  const plantMarkers = plantTokens(blanked).map((token) => {
    /** @type {MarkerKind} */
    let kind = "row_label";
    const plantInlineFor =
      /\(\s*for\s+$/i.test(blanked.slice(Math.max(0, token.start - 8), token.start)) &&
      /^\s*\)/.test(blanked.slice(token.end, token.end + 3));
    if (within(diagrams, token.start, token.end)) {
      kind = "diagram_title";
    } else if (
      within(articles, token.start, token.end) &&
      (isParenthesized(blanked, token.start, token.end) || plantInlineFor)
    ) {
      kind = "article_title";
    } else if (within(brackets, token.start, token.end)) {
      kind = "link";
    } else if (
      isParenthesized(blanked, token.start, token.end) ||
      (/\(\s*for\s+$/i.test(blanked.slice(Math.max(0, token.start - 8), token.start)) &&
        /^\s*\)/.test(blanked.slice(token.end, token.end + 3)))
    ) {
      kind = "inline_for";
    }

    return { axis: "plant", kind, value: token.value, exclude: token.exclude, start: token.start, end: token.end };
  });

  return [...engineMarkers, ...plantMarkers].sort((left, right) => left.start - right.start);
}

/**
 * Split text into segments of constant scope.
 *
 * Per axis, three layers apply, strongest first:
 *   1. UNRESOLVED -- from a legend, a column header, or an unknown code to the
 *      end of the text. Nothing can be paired with a variant there.
 *   2. OVERLAY -- a (for X) block or a row label, until the next one on the same
 *      axis, a diagram or article title, a numbered step, or the end of the text.
 *   3. BASE -- an article title or a diagram title, until the next one. Only
 *      this layer is handed to the next page (`carryOut`); an article line
 *      resets it even when its title names no variant.
 *
 * `entry` is for text that starts mid-page -- one stored chunk -- and is the
 * scope in effect at its first word (the entry scope P2 stores per chunk). Unlike `carryIn`,
 * which hands one page's title to the next, it seeds every layer: an inherited
 * block or row label stays in force until the first thing that would end it,
 * and an inherited legend or column header until the end of the text. The
 * stored scope records only the layer that was in force, not the title under
 * it, so when an inherited block ends the title it falls back to is unknown and
 * reads as unresolved (never as "no engine"). Omitted, nothing changes.
 *
 * @param {string} text
 * @param {{ carryIn?: Scope, entry?: Scope | null }} [options]
 * @returns {{ segments: ScopeSegment[], carryOut: Scope, markers: ScopeMarker[] }}
 */
export function resolveSegments(text, { carryIn = EMPTY_SCOPE, entry = null } = {}) {
  const source = String(text || "");
  const blanked = blankAccountHeader(source);
  const markers = findScopeMarkers(source);

  /** @type {Array<{ at: number, apply: (state: any) => void }>} */
  const events = [];
  for (const at of articleSpans(blanked).map((span) => span.start)) {
    events.push({
      at,
      apply: (state) => {
        for (const axis of AXES) {
          state[axis].base = null;
          state[axis].overlay = null;
          state[axis].mixed = false;
        }
      },
    });
  }
  for (const match of [...blanked.matchAll(NUMBERED_STEP), ...blanked.matchAll(TABLE_FOOTNOTE)]) {
    events.push({
      at: match.index,
      apply: (state) => {
        for (const axis of AXES) {
          state[axis].overlay = null;
        }
      },
    });
  }
  // A diagram title or an article title is judged as a WHOLE: one clear variant
  // scopes it; two different variants, or a code nobody can read, make it an
  // unresolved base that carries on like any title. Otherwise the print order of
  // "<2AZ-FE / 2ZR-FE>" would decide, and a misread "<2ZA-FE>" would leave the
  // previous diagram's engine in force on the pages that follow it.
  const titleGroups = [
    ...rangesOf(DIAGRAM_GROUP, blanked).map((range) => ({ ...range, kind: "diagram_title" })),
    ...articleSpans(blanked).map((range) => ({ ...range, kind: "article_title" })),
  ];
  const groupOf = (marker) =>
    titleGroups.find(
      (group) =>
        marker.start >= group.start &&
        marker.end <= group.end &&
        (marker.kind === group.kind || marker.kind === "unknown_code")
    );
  const grouped = new Set();
  for (const group of titleGroups) {
    for (const axis of AXES) {
      const members = markers.filter((marker) => marker.axis === axis && groupOf(marker) === group);
      if (!members.length) {
        continue;
      }
      members.forEach((marker) => grouped.add(marker));
      const variants = new Set(members.map((marker) => `${marker.value}|${marker.exclude}`));
      const readable = members.every((marker) => marker.kind !== "unknown_code");
      const base =
        readable && variants.size === 1
          ? { value: /** @type {string} */ (members[0].value), exclude: members[0].exclude, kind: group.kind }
          : { unresolved: /** @type {true} */ (true), kind: group.kind };
      events.push({
        at: members[0].start,
        apply: (state) => {
          state[axis].base = base;
          state[axis].overlay = null;
          state[axis].mixed = false;
        },
      });
    }
  }

  for (const marker of markers) {
    if (grouped.has(marker)) {
      continue;
    }
    events.push({
      at: marker.start,
      apply: (state) => {
        const layer = state[marker.axis];
        const differsFromBase =
          layer.base &&
          "value" in layer.base &&
          (UNRESOLVED_KINDS.has(marker.kind) ||
            `${marker.value}|${marker.exclude}` !== `${layer.base.value}|${layer.base.exclude}`);
        if (
          (UNRESOLVED_KINDS.has(marker.kind) || OVERLAY_KINDS.has(marker.kind) || marker.kind === "mention") &&
          differsFromBase
        ) {
          layer.mixed = true;
        }
        if (marker.kind === "mention") {
          // A passing reference cannot say which engine the text after it
          // covers. Repeating the engine already in force changes nothing;
          // anything else leaves the stretch unresolved until the next label,
          // numbered step, or title -- never the mentioned engine's.
          const inForce = layer.overlay || layer.base;
          const repeats =
            inForce && "value" in inForce && inForce.value === marker.value && inForce.exclude === marker.exclude;
          if (!repeats) {
            layer.overlay = { unresolved: true, kind: "mention" };
          }
        } else if (UNRESOLVED_KINDS.has(marker.kind)) {
          layer.unresolved = layer.unresolved || { unresolved: true, kind: marker.kind };
        } else if (BASE_KINDS.has(marker.kind)) {
          layer.base = { value: /** @type {string} */ (marker.value), exclude: marker.exclude, kind: marker.kind };
          layer.overlay = null;
        } else if (OVERLAY_KINDS.has(marker.kind)) {
          layer.overlay = { value: /** @type {string} */ (marker.value), exclude: marker.exclude, kind: marker.kind };
        }
        // Links never scope the text around them.
      },
    });
  }
  // Stable order: at one offset, an article reset runs before the title marker
  // inside it, because spans start at "Vehicle >" which precedes the title.
  events.sort((left, right) => left.at - right.at);

  // Only a title's scope crosses a page -- including an unresolved title.
  const readCarry = (axisScope) => (axisScope && BASE_KINDS.has(axisScope.kind) ? axisScope : null);
  const state = entry
    ? { engine: seedLayer(entry.engine), plant: seedLayer(entry.plant) }
    : {
        engine: { base: readCarry(carryIn.engine), overlay: null, unresolved: null, mixed: false },
        plant: { base: readCarry(carryIn.plant), overlay: null, unresolved: null, mixed: false },
      };
  /** @returns {Scope} */
  const current = () => ({
    engine: state.engine.unresolved || state.engine.overlay || state.engine.base,
    plant: state.plant.unresolved || state.plant.overlay || state.plant.base,
  });

  /** @type {ScopeSegment[]} */
  const segments = [];
  let segmentStart = 0;
  let index = 0;
  while (index < events.length) {
    const at = events[index].at;
    if (at > segmentStart) {
      segments.push({ start: segmentStart, end: at, scope: current() });
      segmentStart = at;
    }
    while (index < events.length && events[index].at === at) {
      events[index].apply(state);
      index += 1;
    }
  }
  if (source.length > segmentStart || segments.length === 0) {
    segments.push({ start: segmentStart, end: source.length, scope: current() });
  }

  return {
    segments,
    carryOut: { engine: carryBase(state.engine), plant: carryBase(state.plant) },
    markers,
  };
}

/**
 * The layers of one axis at the start of a chunk, rebuilt from the one scope
 * that was in force there (see `entry` in resolveSegments). A title is a base;
 * a block or row label is an overlay over a title nobody recorded; a legend,
 * column header, or unreadable code is unresolved to the end of the text, as it
 * is on the page.
 *
 * @param {AxisScope | undefined} axisScope
 */
function seedLayer(axisScope) {
  const layer = { base: /** @type {AxisScope} */ (null), overlay: /** @type {AxisScope} */ (null), unresolved: /** @type {AxisScope} */ (null), mixed: false };

  if (!axisScope) {
    return layer;
  }
  if (BASE_KINDS.has(axisScope.kind)) {
    layer.base = axisScope;
  } else if ((OVERLAY_KINDS.has(axisScope.kind) && "value" in axisScope) || axisScope.kind === "mention") {
    // An inherited mention is an overlay too: it ends where the page's would.
    layer.overlay = axisScope;
    layer.base = { unresolved: true, kind: "inherited_block" };
  } else {
    layer.unresolved = "unresolved" in axisScope ? axisScope : { unresolved: true, kind: axisScope.kind };
  }

  return layer;
}

/**
 * What a page hands the next one on an axis: its title scope -- unless, after
 * that title, the page opened a block for a different variant or something
 * unreadable. The next page may continue that block with no marker of its own,
 * so it starts unresolved rather than inheriting the title's engine (final
 * review C2: a 2ZR-FE title carried onto a page that continued a 2AZ-FE block).
 *
 * @param {{ base: AxisScope, mixed: boolean }} layer
 * @returns {AxisScope}
 */
function carryBase(layer) {
  if (layer.mixed && layer.base && "value" in layer.base) {
    return { unresolved: true, kind: layer.base.kind };
  }
  return layer.base;
}

/**
 * The scope in effect at a character offset. An offset at or past the end
 * reads the last segment.
 *
 * @param {ScopeSegment[]} segments
 * @param {number} offset
 * @returns {Scope}
 */
export function scopeAt(segments, offset) {
  if (!segments.length) {
    return EMPTY_SCOPE;
  }

  const found = segments.find((segment) => offset >= segment.start && offset < segment.end);
  return found ? found.scope : segments[segments.length - 1].scope;
}

/** Character offset of each word in a single-space-joined word list. */
function wordOffsets(words) {
  const offsets = [];
  let at = 0;
  for (const word of words) {
    offsets.push(at);
    at += word.length + 1;
  }
  return offsets;
}

/**
 * Scope every page of one document, and every stored chunk on it.
 *
 * Page text is normalized exactly as the chunker normalizes it, so chunk `i`
 * of a page starts at word `chunkStartWordIndex(i)` of `text`. A chunk's
 * `entryScope` is the scope in effect at its first word -- which is how a chunk
 * that names no engine itself still knows it sits inside a 2AZ-FE block.
 *
 * @param {Array<{ pageNumber: number, text: string }>} pages
 */
export function computeDocumentScopes(pages) {
  const ordered = [...(pages || [])].sort((left, right) => left.pageNumber - right.pageNumber);
  /** @type {Scope} */
  let carry = EMPTY_SCOPE;

  return ordered.map(({ pageNumber, text: rawText }) => {
    const words = normalizeChunkWords(rawText);
    const text = words.join(" ");
    const { segments, carryOut, markers } = resolveSegments(text, { carryIn: carry });
    carry = carryOut;

    const offsets = wordOffsets(words);
    const chunks = [];
    // Same loop shape as chunkPageText, so the chunk count matches storage.
    for (let chunkIndex = 0; chunkIndex * CHUNK_WORD_STEP < words.length; chunkIndex += 1) {
      const startWord = chunkStartWordIndex(chunkIndex);
      const endWord = Math.min(startWord + CHUNK_WORD_SIZE, words.length);
      const startChar = offsets[startWord];
      const endChar = endWord < words.length ? offsets[endWord] : text.length;

      chunks.push({
        chunkIndex,
        entryScope: scopeAt(segments, startChar),
        ownMarkers: markers.filter((marker) => marker.start >= startChar && marker.start < endChar),
      });

      if (startWord + CHUNK_WORD_SIZE >= words.length) {
        break;
      }
    }

    return { pageNumber, text, segments, chunks };
  });
}

/**
 * @typedef {"applies"|"other_variant"|"unresolved"|"not_stated"} ApplicabilityVerdict
 */

const PROFILE_FIELD_BY_AXIS = { engine: "engineCode", plant: "buildPlant" };

/**
 * Judge one axis. Unknown is never a match: a scoped axis whose owner value is
 * not set is `unresolved`.
 *
 * @param {AxisScope} axisScope
 * @param {string | null} ownerValue
 * @returns {ApplicabilityVerdict}
 */
function classifyAxis(axisScope, ownerValue) {
  if (!axisScope) {
    return "not_stated";
  }
  if ("unresolved" in axisScope) {
    return "unresolved";
  }
  if (!ownerValue) {
    return "unresolved";
  }

  const matches = axisScope.value === ownerValue;
  return matches !== axisScope.exclude ? "applies" : "other_variant";
}

/**
 * Classify a scope against the owner's vehicle profile. By default only the
 * engine axis is checked (N5 decision #9); pass `axes` to add the plant.
 *
 * Combination is fail-closed: any axis naming another variant makes the whole
 * verdict `other_variant`; otherwise any unresolved axis makes it `unresolved`;
 * `applies` needs at least one axis to apply and none to object.
 *
 * @param {Scope} scope
 * @param {import("./vehicleApplicabilityProfile.js").ApplicabilityProfile} profile
 * @param {{ axes?: Array<"engine" | "plant"> }} [options]
 * @returns {{ verdict: ApplicabilityVerdict, byAxis: Partial<Record<"engine" | "plant", ApplicabilityVerdict>> }}
 */
export function classifyScope(scope, profile, { axes = ["engine"] } = {}) {
  /** @type {Partial<Record<"engine" | "plant", ApplicabilityVerdict>>} */
  const byAxis = {};
  for (const axis of axes) {
    byAxis[axis] = classifyAxis(scope[axis], profile[PROFILE_FIELD_BY_AXIS[axis]]);
  }

  const verdicts = Object.values(byAxis);
  /** @type {ApplicabilityVerdict} */
  let verdict = "not_stated";
  if (verdicts.includes("other_variant")) {
    verdict = "other_variant";
  } else if (verdicts.includes("unresolved")) {
    verdict = "unresolved";
  } else if (verdicts.includes("applies")) {
    verdict = "applies";
  }

  return { verdict, byAxis };
}

/**
 * Where a new article, or a numbered step or table footnote, ends the row label
 * or block before it: the same offsets resolveSegments ends them at, for a
 * reader that needs the boundaries without the scopes.
 *
 * @param {string} text
 * @returns {Array<{ at: number, article: boolean }>}
 */
export function findScopeResets(text) {
  const blanked = blankAccountHeader(String(text || ""));

  return [
    ...articleSpans(blanked).map((span) => ({ at: span.start, article: true })),
    ...[...blanked.matchAll(NUMBERED_STEP), ...blanked.matchAll(TABLE_FOOTNOTE)].map((match) => ({
      at: match.index,
      article: false,
    })),
  ];
}
