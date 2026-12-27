import { normalizeText } from "../../utils/text.js";
import {
  CLAIM_KINDS,
  describeSuggestedDiagnostics,
  PROCEDURE_CONFIRMED,
  PROCEDURE_NOT_CONFIRMED,
  taskLabel,
} from "./repairPlanEvidenceContract.js";
// The safety rubric lives in its own module so the "is this safety critical"
// keyword list and the "which warnings apply" rule table stay in sync.
import { classifyRepairTask } from "../safetyClassifier.js";

/** @typedef {typeof import("../chunkRetrievalService.js").retrieveRelevantChunks} Retriever */

// The default retriever is loaded on first use, not at import. The retriever
// module imports database.js, which opens the real database as a side effect of
// being imported -- so a static import here made every importer of these pure
// tools (the task extractor, readiness, the checklist) open it too. The agent
// loop injects its own retriever, so this default is reached only when a search
// runs without one, and then it behaves exactly as the static import did. An
// offline tool that imports only the pure functions no longer touches a database.
/** @type {Retriever} */
const retrieveRelevantChunksLazily = async (question, options) => {
  const { retrieveRelevantChunks } = await import("../chunkRetrievalService.js");

  return retrieveRelevantChunks(question, options);
};

// Deterministic tools the repair-planning agent can call.
//
// Each tool has a JSON schema (so the model knows how to call it) and a plain
// `execute` function that does real, testable work. Keeping the executors
// deterministic means the structured artifacts the UI renders do not depend on
// model randomness, and the whole pipeline can be tested without a live model.

// Fallback system detection, used ONLY when no safety rule claims the task.
//
// Bounded patterns, not substring `includes`. The old list matched substrings,
// which mis-filed real work: "abs" hit "shock ABSorber" (Brakes), and a bare
// "steering" made "steering wheel audio switch" Suspension repair. Anything
// hazardous is classified by safetyClassifier instead, so this table only has to
// name non-hazard systems.
const SYSTEM_PATTERNS = [
  {
    system: "Engine",
    pattern:
      /\bengines?\b|\bidles?\b|\bidling\b|\bmisfires?\b|\bspark plugs?\b|\bignition coils?\b|\btiming (chain|belt|cover)\b|\bengine oil\b|\boil (pan|filter|change|pressure)\b|\bvalves?\b|\bintake\b|\bthrottle\b|\bcamshafts?\b|\bhead gasket\b/,
  },
  {
    system: "Transmission",
    pattern:
      /\btransmissions?\b|\btransaxles?\b|\bclutch\b|\bgears?\b|\bshift(ing|er)?\b|\bsolenoids?\b|\batf\b/,
  },
  {
    system: "HVAC",
    pattern:
      /\bheaters?\b|\ba\/?c\b|\bair conditioning\b|\bblowers?\b|\bcabin (air )?filters?\b|\bvents?\b|\bdefrost(er)?\b|\brefrigerant\b/,
  },
  {
    system: "Electrical",
    pattern:
      /\bfuses?\b|\bsensors?\b|\bheadlights?\b|\btail ?lights?\b|\bcharging system\b|\brelays?\b|\bgrounds?\b/,
  },
];

const ADVANCED_TERMS = ["timing", "transmission", "clutch", "head gasket", "valve", "rebuild", "camshaft"];
const INTERMEDIATE_TERMS = ["alternator", "starter", "strut", "radiator", "water pump", "caliper", "injector"];

const SKILL_RANK = { beginner: 1, intermediate: 2, advanced: 3 };
const DIFFICULTY_RANK = { beginner: 1, intermediate: 2, advanced: 3 };

function detectFallbackSystem(text) {
  const lowered = String(text || "").toLowerCase();

  for (const entry of SYSTEM_PATTERNS) {
    if (entry.pattern.test(lowered)) {
      return entry.system;
    }
  }

  return "General";
}

/**
 * The one place a task's system, hazards, warnings, and readiness verdict are
 * decided. Everything downstream (extraction, readiness, checklist) reads this
 * result rather than re-deriving its own answer from different inputs.
 *
 * `text` is the full task text. An explicit `system` (present on model-supplied
 * tasks reaching checkRepairReadiness / buildOwnerChecklist) is included in the
 * hazard match so "system: Brakes" still counts, but the DERIVED system is never
 * fed back in -- that loop is what let a task be blocked with no matching hazard.
 */
function classifyTask(text, explicitSystem = "") {
  const hazardText = `${text || ""} ${explicitSystem || ""}`;
  const classification = classifyRepairTask(hazardText, {
    fallbackSystem: detectFallbackSystem(text),
  });

  return {
    ...classification,
    system: explicitSystem || classification.system || "General",
  };
}

function detectDifficulty(text) {
  const lowered = text.toLowerCase();

  if (ADVANCED_TERMS.some((term) => lowered.includes(term))) {
    return "advanced";
  }

  if (INTERMEDIATE_TERMS.some((term) => lowered.includes(term))) {
    return "intermediate";
  }

  return "beginner";
}

function buildKeywords(text, system) {
  const stopWords = new Set([
    "the", "and", "for", "with", "that", "this", "from", "when", "after", "before",
    "have", "has", "was", "are", "but", "not", "you", "your", "its", "car", "vehicle",
  ]);

  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !stopWords.has(word));

  const unique = [...new Set(words)].slice(0, 5);

  if (system && system !== "General") {
    unique.unshift(system.toLowerCase());
  }

  return [...new Set(unique)].slice(0, 6);
}

function splitBriefIntoFragments(brief) {
  return brief
    .split(/\r?\n|(?<=[.!?])\s+|;|•|\s-\s/)
    .map((fragment) => normalizeText(fragment))
    .filter(Boolean);
}

// --- Canonical task rules --------------------------------------------------
//
// The delimiters above never split on a conjunction, so "replace the front
// brakes and diagnose a steering shake" arrived as ONE task. That matters
// beyond tidiness: a task needs only one accepted claim to count as covered, so
// a single brake citation could certify an ungrounded steering diagnosis.
//
// Splitting on every "and" is worse -- it turns object lists ("pads, rotors,
// and calipers") and procedure steps ("lift the car and support it on stands")
// into fabricated tasks. So a split requires affirmative evidence on BOTH
// sides: each must carry its own action verb and its own object. When that
// evidence is missing the fragment stays whole and is marked `compound`, which
// the evidence contract uses to demand a claim per clause rather than one claim
// for the pair.

const REPAIR_ACTION_VERBS = [
  // Repair
  "replace", "swap", "change", "install", "rebuild", "bleed", "flush", "service",
  "repair", "fix", "adjust", "align", "rotate", "refill", "reseal", "resurface",
  // Inspection
  "inspect", "check", "measure", "test",
  // Diagnostic
  "diagnose", "troubleshoot", "trace", "scan",
];

// Setup verbs that describe positioning the car, never an independent job.
// Excluded deliberately: "lift the car and support it on stands" is one repair.
const HANDLING_VERBS = ["lift", "raise", "lower", "support", "secure", "place", "set", "park", "jack", "hold"];

// Jobs named as nouns rather than verb phrases.
const NOMINALIZED_JOBS = ["oil change", "brake job", "alignment", "tune-up", "tune up", "coolant flush"];

// Backstop for degenerate-task rejection when the system classifier returns
// "General" and no action verb is present. Deliberately excludes "car" and
// "vehicle" so "car makes noise" is still rejected as too vague to plan.
const COMPONENT_NOUNS = [
  "oil", "filter", "fluid", "belt", "hose", "battery", "tire", "tyre", "wheel", "bulb",
  "wiper", "mirror", "bumper", "door", "window", "mount", "bushing", "gasket", "seal",
  "pump", "pulley", "thermostat", "muffler", "exhaust", "axle", "bearing", "rotor",
  "drum", "pad", "shoe", "spark", "plug", "coil", "sensor", "fuse", "relay",
  "alternator", "starter", "radiator", "coolant", "transmission", "clutch", "brake",
  "caliper", "strut", "shock", "suspension", "steering", "engine", "injector",
];

// Words that cannot serve as a task's object.
const OBJECTLESS_WORDS = new Set([
  "the", "a", "an", "my", "its", "it", "them", "they", "this", "that", "these", "those",
  "and", "or", "then", "also", "plus", "for", "with", "to", "on", "in", "at", "of",
  "from", "into", "onto", "off", "out", "up", "down", "again", "spec", "specs", "both",
  "all", "car", "vehicle", "side", "sides",
]);

const CONJUNCTION_PATTERN = /\s+(?:as well as|and also|and then|and|then|also|plus)\s+/i;

const wordCount = (text) => (text.trim() ? text.trim().split(/\s+/).length : 0);

const buildWordListPattern = (words) => new RegExp(`\\b(?:${words.join("|")})\\b`, "i");

// Handling verbs need no pattern of their own: they are excluded simply by not
// appearing in REPAIR_ACTION_VERBS, so `hasRepairAction` never fires for them.
// The list is still used to keep them from counting as a task's object.
const ACTION_VERB_PATTERN = buildWordListPattern(REPAIR_ACTION_VERBS);
const NOMINALIZED_JOB_PATTERN = new RegExp(
  `(?:${NOMINALIZED_JOBS.map((job) => job.replace(/[-\s]/g, "[-\\s]")).join("|")})`,
  "i"
);
const COMPONENT_NOUN_PATTERN = buildWordListPattern(COMPONENT_NOUNS.map((noun) => `${noun}s?`));

/**
 * Does this text describe a repair, inspection, or diagnostic ACTION of its own?
 * A side made only of nouns is a continuation of the other side's verb.
 */
function hasRepairAction(text) {
  return ACTION_VERB_PATTERN.test(text) || NOMINALIZED_JOB_PATTERN.test(text);
}

/**
 * Does this text carry its own object? A verb aimed at a pronoun or a bare
 * adverb ("check them thoroughly", "torque to spec") is a step, not a task.
 */
function hasOwnObject(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .some(
      (word) =>
        word.length >= 3 &&
        !OBJECTLESS_WORDS.has(word) &&
        !word.endsWith("ly") &&
        !REPAIR_ACTION_VERBS.includes(word) &&
        !HANDLING_VERBS.includes(word)
    );
}

/** All three split tests. Both sides must pass or the fragment stays whole. */
function isIndependentRepairClause(side) {
  return wordCount(side) >= 3 && hasRepairAction(side) && hasOwnObject(side);
}

/**
 * Splits on a coordinating conjunction only when both sides independently read
 * as repair work. Default is NOT to split.
 */
function splitOnConjunctions(fragment, depth = 0) {
  if (depth >= 4) {
    return [fragment];
  }

  let searchFrom = 0;

  while (searchFrom < fragment.length) {
    const match = CONJUNCTION_PATTERN.exec(fragment.slice(searchFrom));

    if (!match) {
      break;
    }

    const splitAt = searchFrom + match.index;
    const left = fragment.slice(0, splitAt).trim();
    const right = fragment.slice(splitAt + match[0].length).trim();

    if (isIndependentRepairClause(left) && isIndependentRepairClause(right)) {
      return [...splitOnConjunctions(left, depth + 1), ...splitOnConjunctions(right, depth + 1)];
    }

    searchFrom = splitAt + match[0].length;
  }

  return [fragment];
}

/**
 * A fragment kept whole despite containing a conjunction may still cover two
 * things. Recording the clauses lets the evidence contract require a claim for
 * each instead of accepting one claim for the pair.
 */
function describeClauses(text) {
  const clauses = text
    .split(new RegExp(CONJUNCTION_PATTERN.source, "gi"))
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);

  return clauses.length > 1 ? clauses : [];
}

/** Normalized form used only for duplicate detection. */
function taskDedupeKey(title) {
  return title.toLowerCase().replace(/[.!?]+$/, "").replace(/\s+/g, " ").trim();
}

/**
 * Is this fragment specific enough to plan against? "help" and "car makes
 * noise" are not: planning them produces a confident-looking task built on
 * nothing. Rejecting them is what makes the "no canonical tasks" readiness
 * branch reachable instead of dead code.
 */
function isPlannableTask(text, classification) {
  if (wordCount(text) < 3) {
    return false;
  }

  return (
    classification.system !== "General" ||
    classification.safetyCritical ||
    hasRepairAction(text) ||
    COMPONENT_NOUN_PATTERN.test(text)
  );
}

// --- Symptom and context sentences (roadmap PL-2) ---------------------------
//
// "They squeal when I brake." after a repair is a symptom, not a second repair.
// Such a sentence becomes a SUGGESTED DIAGNOSTIC ACTION. A real request misread
// as a symptom would drop out of the plan, so a sentence is moved only when
// EVERY clause is a symptom or background and nothing in it asks for work or
// names a failed part. Anything unclear stays a repair task.

const REQUEST_PATTERN = new RegExp(
  `\\b(?:${REPAIR_ACTION_VERBS.map((verb) => verb.replace(/e$/, "")).join(
    "|"
  )})(?:e|s|es|ed|ing|p?ped|p?ping|ment)?\\b` +
    "|\\b(?:needs?|needed|needing|wants?|wanted|should|must|please|due|overdue|like to|have to|has to|going to|new|job|" +
    "remov\\w*|tighten\\w*|clean\\w*|lubricat\\w*|eliminate|get rid of|look(?:ed|ing)? (?:at|into)|tune[- ]?up)\\b",
  "i"
);

// A part named as failed is a repair, not a symptom: "The worn pads squeal."
const FAILED_PART_PATTERN = /\b(?:worn|dead|broken|cracked|failed|blown|torn|seized)\b/i;

const SYMPTOM_PATTERN = new RegExp(
  "\\b(?:squeal|squeak|grind|shake|vibrat|rattl|clunk|clank|stall|misfir|hesitat|leak|smok|overheat|shudder|whin|wobbl|puls)\\w*\\b" +
    "|\\b(?:shaking|shaky|shook|surg(?:es|ing)|humm(?:s|ing)|hums|knock(?:s|ing)|tick(?:s|ing)|jerk(?:s|ing|y)|slip(?:s|ping)|pull(?:s|ing))\\b" +
    "|\\b(?:noises?|noisy|rough|weak|smells?|light (?:is|came|comes|stays) on|won'?t|doesn'?t|isn'?t working)\\b",
  "i"
);

// How a symptom sentence opens: it names the thing misbehaving, or the noise.
// "Stop the brake squeal" and "Leaking water pump" open neither way.
const SYMPTOM_OPENING_PATTERN =
  /^(?:the|my|it|they|this|these|there|car|engine|steering|brakes?|front|rear|left|right)\b|^(?:an? )?\w+ (?:noise|sound|smell|vibration)\b/i;

const WHEN_CLAUSE_PATTERN = /^(?:when|while|if|after|at|during|especially|only|sometimes)\b/i;
const DUE_CLAUSE_PATTERN = /^(?:it|they)(?:'s|'re| is| are) (?:over)?due[.!]?$/i;
const ON_HAND_CLAUSE_PATTERN = /^i(?:'ve| have| already have)\b.*\b(?:already|ready|on hand)\b/i;

const REFERRING_WORD_PATTERN = /\b(?:it|them|they|both|this|that|these|those)\b/i;
const REFERRING_OPENING_PATTERN = /^(?:it|they|both|this|that|these|those)\b/i;

/** Is every clause of this sentence a symptom or background about the job? */
function isSymptomOrContext(sentence) {
  // The warning light's name is not a request to check anything.
  const text = sentence.replace(/\bcheck engine\b/gi, "engine warning");
  const clauses = text
    .split(/,\s*/)
    .flatMap((part) => part.split(new RegExp(CONJUNCTION_PATTERN.source, "gi")))
    .map((clause) => clause.trim())
    .filter(Boolean);
  const isBackground = (clause) =>
    DUE_CLAUSE_PATTERN.test(clause) ||
    (ON_HAND_CLAUSE_PATTERN.test(clause) && !REQUEST_PATTERN.test(clause));
  const isSymptom = (clause, index) =>
    SYMPTOM_PATTERN.test(clause) && (index > 0 || SYMPTOM_OPENING_PATTERN.test(clause));
  let described = false;

  for (const [index, clause] of clauses.entries()) {
    if (isBackground(clause)) {
      described = true;
      continue;
    }
    if (REQUEST_PATTERN.test(clause) || FAILED_PART_PATTERN.test(clause)) {
      return false;
    }
    if (WHEN_CLAUSE_PATTERN.test(clause)) {
      continue;
    }
    if (!isSymptom(clause, index)) {
      return false;
    }
    described = true;
  }

  return described;
}

/**
 * Does this sentence ask for work without saying on what? "They need replacing"
 * after "The brakes grind." makes the brakes a real repair, and the app cannot
 * tell which sentence "they" means, so every symptom sentence then stays a task.
 */
function isRequestWithoutOwnSubject(sentence) {
  if (isSymptomOrContext(sentence)) {
    return false;
  }

  // "Handle it", "take care of that": no list of verbs covers these, so any
  // sentence that points back without naming a part counts.
  if (REFERRING_WORD_PATTERN.test(sentence) && !COMPONENT_NOUN_PATTERN.test(sentence)) {
    return true;
  }

  return (
    REQUEST_PATTERN.test(sentence) &&
    (REFERRING_OPENING_PATTERN.test(sentence) ||
      !isPlannableTask(sentence, classifyTask(sentence)))
  );
}

// --- Tool: extract_repair_tasks -------------------------------------------

/**
 * `tasks` are what the plan is built on and scored against.
 * `suggestedDiagnostics` are the brief's symptom and context sentences: shown
 * with their hazard warnings, given no task id, so no claim can attach to one
 * and nothing counts one as a repair. Its hazard and difficulty still count
 * in readiness, exactly as they would in a task.
 *
 * A brief that ONLY describes symptoms has nothing else to plan, so its
 * sentences stay tasks (the manuals are still searched) and each carries
 * `suggestedDiagnostic: true`, which holds readiness at `not_ready`.
 *
 * @param {{ brief?: string }} [args]
 * @returns {{ tasks: any[], suggestedDiagnostics: any[] }}
 */
export function extractRepairTasks({ brief } = {}) {
  const normalizedBrief = normalizeText(brief);

  if (!normalizedBrief) {
    return { tasks: [], suggestedDiagnostics: [] };
  }

  // No fallback to the whole brief when nothing survives the fragment filter.
  // The old fallback guaranteed at least one task for ANY non-blank brief, so
  // "help" became a task titled "help" and the zero-task readiness branch could
  // never be reached.
  const sentences = splitBriefIntoFragments(normalizedBrief);
  const fragments = sentences
    .filter((sentence) => wordCount(sentence) >= 3)
    .flatMap((sentence) => splitOnConjunctions(sentence));
  // "They are due" right after a symptom asks for work on what the symptom named;
  // after a repair ("Change the oil. It is due.") it is only background.
  const canSuggest = !sentences.some(
    (sentence, index) =>
      isRequestWithoutOwnSubject(sentence) ||
      (index > 0 &&
        DUE_CLAUSE_PATTERN.test(sentence) &&
        isSymptomOrContext(sentences[index - 1]))
  );

  const planned = [];
  const seen = new Set();

  for (const fragment of fragments) {
    const classification = classifyTask(fragment);

    if (!isPlannableTask(fragment, classification)) {
      continue;
    }

    const title = fragment.length > 120 ? `${fragment.slice(0, 117)}...` : fragment;
    const key = taskDedupeKey(title);

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);

    const { system } = classification;
    const clauses = describeClauses(fragment);

    planned.push({
      isSuggestion: canSuggest && isSymptomOrContext(fragment),
      title,
      system,
      difficulty: detectDifficulty(fragment),
      safetyFlags: classification.flags,
      // Carried on the task so readiness and the checklist reuse THIS decision
      // instead of re-classifying the (possibly truncated) title and reaching a
      // different answer.
      safetyCritical: classification.safetyCritical,
      // Kept whole despite joining two clauses: evidence must cover each.
      compound: clauses.length > 1,
      clauses,
      keywords: buildKeywords(fragment, system),
    });
  }

  const symptomOnly = planned.length > 0 && planned.every((entry) => entry.isSuggestion);
  const tasks = [];
  const suggestedDiagnostics = [];

  for (const { isSuggestion, ...entry } of planned) {
    if (isSuggestion && !symptomOnly) {
      suggestedDiagnostics.push({
        title: entry.title,
        system: entry.system,
        difficulty: entry.difficulty,
        safetyFlags: entry.safetyFlags,
        safetyCritical: entry.safetyCritical,
      });
    } else {
      tasks.push({
        id: tasks.length + 1,
        ...entry,
        ...(symptomOnly ? { suggestedDiagnostic: true } : {}),
      });
    }
  }

  return { tasks, suggestedDiagnostics };
}

// --- Tool: search_repair_docs ---------------------------------------------

function buildSnippet(text) {
  const normalized = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";

  if (!normalized) {
    return "";
  }

  return normalized.length > 220 ? `${normalized.slice(0, 217)}...` : normalized;
}

// How much of a chunk the model is shown per source.
//
// Deliberately far larger than the 220-character citation snippet: the model
// must quote VERBATIM from what it can see, and quotes are verified against
// exactly that text. Showing snippets would make grounding impossible for any
// procedure longer than two sentences, which is most of them.
export const EVIDENCE_CONTEXT_CHAR_LIMIT = 1500;

// How many chunks one search may return. The model chooses `limit`, so this is
// what bounds how much one tool call pulls into the next turn's input: each
// chunk goes back to the model as up to EVIDENCE_CONTEXT_CHAR_LIMIT characters.
// 8 is Ask's own retrieval default.
export const MAX_SEARCH_RESULTS = 8;
export const DEFAULT_SEARCH_RESULTS = 4;

/**
 * The schema's bound, enforced (2B-03). A schema is advice to the model, not a
 * check, and the retriever reads any limit it is handed: 500 used to fetch 500
 * chunks, and 0 fell through to the retriever's own default of 8. Anything
 * that is not a whole number of at least 1 gets the default.
 *
 * @param {unknown} limit
 * @returns {number}
 */
export function clampSearchLimit(limit) {
  const requested = Math.trunc(Number(limit));

  if (!Number.isFinite(requested) || requested < 1) {
    return DEFAULT_SEARCH_RESULTS;
  }

  return Math.min(requested, MAX_SEARCH_RESULTS);
}

function buildEvidenceText(text) {
  const normalized = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";

  return normalized.length > EVIDENCE_CONTEXT_CHAR_LIMIT
    ? normalized.slice(0, EVIDENCE_CONTEXT_CHAR_LIMIT)
    : normalized;
}

/**
 * Run-wide registry of retrieved sources.
 *
 * Source ids are assigned across the WHOLE run, not per search, because one
 * chunk can legitimately support two tasks -- a torque table cited for the
 * front brakes is the same evidence when the rear brakes need it. Scoping ids
 * per search would force the model to re-cite the same text under a new name
 * and would reject honest cross-task citations.
 *
 * The full retrieved text stays here on the server. The model sees
 * `evidenceText`; quotes are verified against that same string.
 */
export function createSourceRegistry() {
  const sources = [];
  const byKey = new Map();
  const byId = new Map();

  return {
    register(chunk) {
      const key = `${chunk.documentId}-${chunk.pageNumber}-${chunk.chunkIndex}`;
      const existing = byKey.get(key);

      if (existing) {
        return existing;
      }

      const source = {
        id: `S${sources.length + 1}`,
        documentId: chunk.documentId,
        documentTitle: chunk.documentTitle,
        originalFilename: chunk.originalFilename,
        pageNumber: chunk.pageNumber,
        chunkIndex: chunk.chunkIndex,
        chunkText: chunk.chunkText,
        evidenceText: buildEvidenceText(chunk.chunkText),
        snippet: buildSnippet(chunk.chunkText),
      };

      sources.push(source);
      byKey.set(key, source);
      byId.set(source.id, source);

      return source;
    },
    get: (id) => byId.get(id),
    list: () => [...sources],
  };
}

/**
 * @param {{ query?: string, limit?: number, taskId?: number }} [args]
 * @param {{ retrieve?: Retriever, sources?: any }} [deps]
 */
export async function searchRepairDocs(
  { query, limit = DEFAULT_SEARCH_RESULTS, taskId } = {},
  { retrieve = retrieveRelevantChunksLazily, sources = null } = {}
) {
  const normalizedQuery = normalizeText(query);

  if (!normalizedQuery) {
    return { query: "", taskId, citations: [], context: "" };
  }

  const rawChunks = await retrieve(normalizedQuery, { limit: clampSearchLimit(limit) });
  const chunks = Array.isArray(rawChunks) ? rawChunks : [];
  const registry = sources || createSourceRegistry();
  const registered = chunks.map((chunk) => registry.register(chunk));

  const citations = registered.map((source) => ({
    sourceId: source.id,
    documentId: source.documentId,
    documentTitle: source.documentTitle,
    originalFilename: source.originalFilename,
    pageNumber: source.pageNumber,
    chunkIndex: source.chunkIndex,
    snippet: source.snippet,
  }));

  // The model gets the full (capped) text, labeled with the run-wide source id
  // it must cite. Quotes are checked against this exact string.
  const context = registered
    .map(
      (source) =>
        `[${source.id}] ${source.documentTitle} (page ${source.pageNumber}): ${source.evidenceText}`
    )
    .join("\n\n");

  return { query: normalizedQuery, taskId, citations, context };
}

// --- Tool: check_repair_readiness -----------------------------------------

// Owner inventories written as a denial. Treating these as "tools listed" is
// what let a brake job with "none" for both fields score 100/100.
const INVENTORY_SENTINELS = new Set([
  "none", "n/a", "na", "n a", "nil", "nothing", "no", "unknown", "not sure",
  "none yet", "dont know", "don't know", "tbd",
]);

/**
 * Splits a trusted owner inventory into normalized entries, dropping sentinels.
 * Exported because the evidence contract matches required items against these
 * same entries.
 *
 * @param {string} [value]
 * @returns {string[]}
 */
export function parseInventory(value) {
  return String(value || "")
    .split(/[,;\n]/)
    .map((entry) =>
      entry
        .toLowerCase()
        .replace(/[.!?]+$/, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter((entry) => entry.length > 0 && !INVENTORY_SENTINELS.has(entry));
}

/**
 * Safety assessment for a task arriving at readiness / checklist generation.
 *
 * Tasks produced by extractRepairTasks already carry a decision; reuse it so the
 * three stages cannot disagree. Model-supplied tasks (the agent may pass its own
 * task objects) have not been classified yet, so classify them here from the
 * same rules. Either way exactly one rule set decides.
 */
function resolveTaskSafety(task) {
  const classification = classifyTask(task?.title || "", task?.system || "");
  const flags =
    Array.isArray(task?.safetyFlags) && task.safetyFlags.length
      ? task.safetyFlags
      : classification.flags;

  // Never report "critical" without a warning to show for it. If a task was
  // hand-built with flags but no recognizable hazard text, the flags themselves
  // are the evidence of criticality.
  const safetyCritical = classification.safetyCritical || flags.length > 0;

  const hazards = classification.hazards.length
    ? classification.hazards
    : safetyCritical
    ? ["declared safety risk"]
    : [];

  return {
    ...classification,
    flags,
    safetyCritical,
    hazards,
    // Recomputed from the RESOLVED hazards so a task can never be critical with
    // an empty reason (which happens when flags were supplied but the title
    // carries no recognizable hazard text).
    blockingReason: hazards.length
      ? `Safety-critical work detected (${hazards.join(
          ", "
        )}). Treat the steps as preparation only and have a professional confirm the repair.`
      : "",
  };
}

/**
 * Scores readiness.
 *
 * `requirements` are the VALIDATED requirement groups from the evidence
 * contract. Without them the tool and part rows cannot be earned: listing a
 * tool chest proves nothing about whether it contains what this repair needs,
 * and an empty requirement list is not evidence that nothing is required.
 *
 * Raw inventory strings are deliberately NOT read here. Whether the owner has
 * what the repair needs is decided in `buildRequirementGroups`, which matches
 * verified requirement names against the parsed inventory; by the time a group
 * arrives its status already encodes that answer. Callers may still pass
 * `availableTools` / `availableParts` — they are ignored.
 *
 * `procedureCompleteness` must be exactly "confirmed" for `ready`; anything
 * else, including leaving it out, counts as not confirmed. No production caller
 * can supply "confirmed" today, so `ready` is unreachable in the app (PL-1).
 *
 * `suggestedDiagnostics` are not repairs, so they add a line saying they were
 * not planned (PL-2). Their hazards and their difficulty count exactly as a task's
 * do, in the safety and skill rows (owner decisions, 2026-12-26), so moving a
 * sentence out of the task list cannot raise either. Tasks
 * that are themselves suggestions (a symptom-only brief) name no repair, so they
 * score nothing and stay `not_ready`; their hazards still need acknowledging.
 *
 * `tasks` is read-only here — accepted as `readonly` so a frozen, server-held
 * task list can be re-scored without being copied.
 *
 * @param {{
 *   tasks?: readonly any[], skillLevel?: string, ackSafety?: boolean,
 *   requirements?: { tools: any, parts: any } | null,
 *   evidenceStatus?: string | null,
 *   procedureCompleteness?: string,
 *   suggestedDiagnostics?: readonly any[],
 * }} [args]
 */
export function checkRepairReadiness({
  tasks = [],
  skillLevel = "beginner",
  ackSafety = false,
  requirements = null,
  evidenceStatus = null,
  procedureCompleteness = PROCEDURE_NOT_CONFIRMED,
  suggestedDiagnostics = [],
} = {}) {
  const procedureConfirmed = procedureCompleteness === PROCEDURE_CONFIRMED;
  const normalizedSkill = SKILL_RANK[skillLevel] ? skillLevel : "beginner";
  const skillRank = SKILL_RANK[normalizedSkill];
  const toolGroup = requirements?.tools || { status: "unknown", required: [], missing: [] };
  const partGroup = requirements?.parts || { status: "unknown", required: [], missing: [] };
  const toolsReady = toolGroup.status === "satisfied" || toolGroup.status === "none_required";
  const partsReady = partGroup.status === "satisfied" || partGroup.status === "none_required";

  // One classification per task, reused for both the critical verdict and the
  // warnings. Previously these came from different places: safetyFlags were
  // computed in extractRepairTasks from the full fragment, while criticality was
  // re-derived here from the (truncated) title plus the system name -- so a task
  // could be blocked with no warning, or warned about without blocking.
  const assessed = [...tasks, ...suggestedDiagnostics].map((task) => ({
    task,
    assessment: resolveTaskSafety(task),
  }));

  const safetyFlaggedTasks = assessed.filter(({ assessment }) => assessment.flags.length > 0);
  const safetyCriticalTasks = assessed.filter(({ assessment }) => assessment.safetyCritical);
  const hasSafetyCritical = safetyCriticalTasks.length > 0;
  const safetyAcknowledged = ackSafety === true;
  const overSkillTasks = [...tasks, ...suggestedDiagnostics].filter(
    (task) => (DIFFICULTY_RANK[task.difficulty] || 1) > skillRank
  );

  const hasTasks = tasks.length > 0;

  const rubric = [
    {
      id: "tools_available",
      label: "Required tools verified and on hand",
      points: 20,
      met: toolsReady,
    },
    {
      id: "parts_available",
      label: "Required parts verified and on hand",
      points: 20,
      met: partsReady,
    },
    {
      id: "skill_match",
      label: "Skill level matches task difficulty",
      points: 30,
      met: hasTasks && overSkillTasks.length === 0,
    },
    {
      id: "safety_reviewed",
      label: "Safety-critical work acknowledged",
      points: 20,
      // Only earned when there is no safety-critical work, or the owner has
      // explicitly acknowledged the risk. Listing tools/parts does not count.
      met: hasTasks && (!hasSafetyCritical || safetyAcknowledged),
    },
    {
      id: "procedure_confirmed",
      label: "Complete procedure confirmed",
      points: 10,
      met: hasTasks && procedureConfirmed,
    },
  ];

  const score = rubric.reduce((total, item) => total + (item.met ? item.points : 0), 0);

  const gaps = [];
  if (toolGroup.status === "unknown") {
    gaps.push("Required tools have not been verified against your documents.");
  } else if (toolGroup.status === "unmet") {
    gaps.push(`Missing verified tools: ${toolGroup.missing.join(", ")}.`);
  }
  if (partGroup.status === "unknown") {
    gaps.push("Required parts have not been verified against your documents.");
  } else if (partGroup.status === "unmet") {
    gaps.push(`Missing verified parts: ${partGroup.missing.join(", ")}.`);
  }
  for (const task of overSkillTasks) {
    gaps.push(
      `"${task.title}" is rated ${task.difficulty} but skill level is ${normalizedSkill}. Consider a shop or extra prep.`
    );
  }
  if (hasSafetyCritical && !safetyAcknowledged) {
    // Name the hazards actually detected rather than a fixed example list, so
    // the blocking reason always matches the warnings shown on the tasks.
    const hazards = [
      ...new Set(safetyCriticalTasks.flatMap(({ assessment }) => assessment.hazards)),
    ];

    gaps.push(
      `Safety-critical work detected (${hazards.join(
        ", "
      )}). Treat the steps as preparation only and have a professional confirm the repair.`
    );
  }

  if (!procedureConfirmed) {
    gaps.push(
      "The complete procedure is not confirmed. The app cannot tell whether any steps are missing, so read the full procedure in your manuals."
    );
  }

  for (const suggestion of suggestedDiagnostics) {
    gaps.push(
      `Suggested diagnostic action, not planned as a repair: "${suggestion.title}" Name the work in your brief to plan it.`
    );
  }

  let level = "not_ready";
  if (score >= 80) {
    level = "ready";
  } else if (score >= 50) {
    level = "almost_ready";
  }

  // Never report "ready" for unacknowledged safety-critical work, regardless of
  // the numeric score, so a beginner is not nudged into an unsafe DIY repair.
  if (hasSafetyCritical && !safetyAcknowledged && level === "ready") {
    level = "almost_ready";
  }

  // Evidence caps. Readiness describes preparation for a repair the documents
  // actually describe; a score built on unverified content cannot outrank the
  // evidence it rests on.
  if (evidenceStatus === "not_found") {
    level = "not_ready";
  } else if (evidenceStatus === "partial" && level === "ready") {
    level = "almost_ready";
  }

  // Checked facts are not a complete procedure (PL-1). A rule of its own rather
  // than a consequence of the points above, so re-weighting the rubric can never
  // make `ready` reachable again by accident.
  if (!procedureConfirmed && level === "ready") {
    level = "almost_ready";
  }

  // No canonical task means there is nothing to be ready for.
  if (!hasTasks) {
    return {
      score: 0,
      level: "not_ready",
      skillLevel: normalizedSkill,
      rubric: rubric.map((item) => ({ ...item, met: false })),
      gaps: ["No canonical repair task could be derived from the brief."],
      safetyCritical: false,
      safetyAcknowledged: true,
      safetyFlags: [],
    };
  }

  // A symptom is not a repair to be ready for. The safety row keeps its real
  // answer so the acknowledgment control and the rubric agree.
  const namesNoRepair = tasks.every((task) => task.suggestedDiagnostic === true);

  if (namesNoRepair) {
    gaps.unshift(
      "No repair was named in the brief, only symptoms, so readiness is not scored. Find the cause, then plan the repair it points to."
    );
  }

  return {
    score: namesNoRepair ? 0 : score,
    level: namesNoRepair ? "not_ready" : level,
    skillLevel: normalizedSkill,
    rubric: namesNoRepair
      ? rubric.map((item) => ({ ...item, met: item.id === "safety_reviewed" && item.met }))
      : rubric,
    gaps,
    safetyCritical: hasSafetyCritical,
    safetyAcknowledged: hasSafetyCritical ? safetyAcknowledged : true,
    safetyFlags: [
      ...new Set(safetyFlaggedTasks.flatMap(({ assessment }) => assessment.flags)),
    ],
  };
}

// --- Tool: build_owner_checklist ------------------------------------------

/**
 * @param {{ tasks?: readonly any[], skillLevel?: string, ackSafety?: boolean }} [args]
 */
export function buildOwnerChecklist({
  tasks = [],
  skillLevel = "beginner",
  ackSafety = false,
} = {}) {
  const skillRank = SKILL_RANK[skillLevel] || 1;
  const safetyAcknowledged = ackSafety === true;

  const checklist = tasks.map((task) => {
    const difficultyRank = DIFFICULTY_RANK[task.difficulty] || 1;
    // Same assessment the readiness check used -- not a second opinion.
    const assessment = resolveTaskSafety(task);
    const { safetyCritical } = assessment;

    // Safety-critical work is recommended to a shop unless the owner explicitly
    // accepts the risk; otherwise fall back to the skill-vs-difficulty split.
    let owner;
    if (safetyCritical && !safetyAcknowledged) {
      owner = "Shop Recommended";
    } else {
      owner = difficultyRank > skillRank ? "Professional shop" : "DIY";
    }

    return {
      taskId: task.id,
      task: taskLabel(task),
      system: task.system || assessment.system,
      owner,
      safetyCritical,
      // A checklist row can say "Shop Recommended" only alongside the warnings
      // that justify it. Carrying them here means the reason travels with the
      // recommendation instead of living only on the task list above it.
      safetyFlags: assessment.flags,
      safetyReason: safetyCritical ? assessment.blockingReason : "",
      priority: difficultyRank,
      // Generic placeholders, not verified repair instructions — labeled so a
      // beginner does not mistake them for a real procedure.
      steps: [
        "Placeholder: review the source procedure and torque specs from the cited documents",
        "Placeholder: gather the required parts and tools",
        task.suggestedDiagnostic && owner === "DIY"
          ? "Placeholder: find the cause of the symptom before choosing a repair"
          : owner === "DIY"
          ? "Placeholder: perform the repair following all safety notes"
          : "Placeholder: schedule and hand off to a professional shop",
        "Placeholder: verify the fix and log the result",
      ],
      done: false,
    };
  });

  // Highest-difficulty tasks first so the owner tackles blockers early.
  checklist.sort((left, right) => right.priority - left.priority || left.taskId - right.taskId);

  return { checklist };
}

// --- Tool: draft_handoff_notes --------------------------------------------

export function draftHandoffNotes({
  tasks = [],
  vehicle = "the vehicle",
  partsNeeded = "",
  suggestedDiagnostics = [],
} = {}) {
  const taskTitles = tasks.map(taskLabel);
  const systems = [...new Set(tasks.map((task) => task.system))];

  const partsShoppingList = [
    `Parts run for ${vehicle}:`,
    ...(normalizeText(partsNeeded)
      ? normalizeText(partsNeeded)
          .split(/,|\n/)
          .map((part) => `- ${part.trim()}`)
          .filter((line) => line.length > 2)
      : ["- Confirm exact parts after reviewing the cited procedures"]),
  ].join("\n");

  const mechanicHandoff = [
    `Vehicle: ${vehicle}`,
    `Systems involved: ${systems.join(", ") || "General"}`,
    "Requested work:",
    ...taskTitles.map((title) => `- ${title}`),
    ...describeSuggestedDiagnostics(suggestedDiagnostics),
    "Please confirm diagnosis before replacing parts and share torque specs used.",
  ].join("\n");

  const maintenanceLogEntry = [
    `Maintenance log - ${vehicle}`,
    `Planned: ${taskTitles.join("; ") || "see brief"}`,
    "Status: planned (not yet started)",
  ].join("\n");

  return {
    partsShoppingList,
    mechanicHandoff,
    maintenanceLogEntry,
  };
}

// --- Tool registry --------------------------------------------------------

// Model-facing schemas.
//
// TRUST BOUNDARY: nothing the owner's readiness depends on appears here. The
// model previously supplied `tasks`, `availableTools`, `availableParts`,
// `skillLevel`, and `ackSafety` as tool arguments, and the registry ran them
// verbatim -- so the model could declare the safety risk acknowledged and hand
// itself a full tool chest. Those values now come only from the frozen trusted
// context the server builds from the request, and the registry below ignores
// any the model sends anyway. `brief` is trusted for the same reason: canonical
// tasks are extracted from the owner's brief before the loop starts.
export const repairToolSchemas = [
  {
    type: "function",
    name: "extract_repair_tasks",
    description:
      "Return the canonical, server-derived repair tasks for this run (id, title, system, difficulty, safety flags, keywords). Takes no arguments: the task list comes from the owner's brief and cannot be replaced.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "search_repair_docs",
    description:
      "Retrieve the most relevant chunks from the owner's uploaded PDF manuals to ground repair steps and torque specs. Returns citations. Every search must name the canonical task it is for.",
    parameters: {
      type: "object",
      properties: {
        taskId: {
          type: "integer",
          description: "The id of the canonical task from extract_repair_tasks that this search supports.",
        },
        query: { type: "string", description: "Keywords describing what to look up." },
        // Declared so the model is told the bound before it asks (1A-20).
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_SEARCH_RESULTS,
          description: `Maximum chunks to return (default ${DEFAULT_SEARCH_RESULTS}, at most ${MAX_SEARCH_RESULTS}).`,
        },
      },
      required: ["taskId", "query"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "check_repair_readiness",
    description:
      "Score the canonical tasks against the readiness rubric (tools, parts, skill match, safety) using the owner's stated inventory and skill. Takes no arguments: every input is owner-supplied and server-held.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "build_owner_checklist",
    description:
      "Turn the canonical tasks into a prioritized owner checklist with DIY vs professional-shop assignment. Takes no arguments. Safety-critical work is labeled Shop Recommended.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "finalize_repair_plan",
    description:
      "Submit the finished plan as atomic claims. Every claim must quote its source verbatim: the server verifies each quote against the retrieved text, checks that the claim itself appears within its own quote, and drops anything it cannot confirm. Send an empty claims array when nothing could be grounded — that is an honest result, and inventing support is not.",
    parameters: {
      type: "object",
      properties: {
        claims: {
          type: "array",
          description: "One entry per grounded statement. May be empty.",
          items: {
            type: "object",
            properties: {
              taskId: {
                type: "integer",
                description: "Canonical task id this claim supports.",
              },
              clauseIndex: {
                type: "integer",
                description:
                  "Required only for tasks marked as covering multiple clauses: which clause (0-based) this claim supports.",
              },
              kind: { type: "string", enum: CLAIM_KINDS },
              claim: {
                type: "string",
                description:
                  "The technical statement, copied from the quote below. Do not paraphrase — it must appear word-for-word inside evidenceQuote. A numeric_spec or safety_instruction must be a whole sentence or clause of the quote, and no claim may drop a 'not' or 'never' before it or cut a range. A claim with a value must name its part, and a numeric_spec's claim or quote must name its task's part.",
              },
              sourceId: { type: "string", description: "Source id from search_repair_docs, e.g. S1." },
              evidenceQuote: {
                type: "string",
                description: "Verbatim excerpt from that source containing the claim.",
              },
              itemName: {
                type: "string",
                description: "Required for required_tool and required_part: the item's full name, as whole words of the claim (at least two words or four letters).",
              },
            },
            required: ["taskId", "kind", "claim", "sourceId", "evidenceQuote"],
            additionalProperties: false,
          },
        },
      },
      required: ["claims"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "draft_handoff_notes",
    description:
      "Draft channel-specific copy: a parts-store shopping list, a mechanic handoff summary, and a maintenance-log entry.",
    parameters: {
      type: "object",
      properties: {
        partsNeeded: {
          type: "string",
          description: "Parts the cited procedures call for, to list on the shopping copy.",
        },
      },
      additionalProperties: false,
    },
  },
];

/**
 * Builds the executors the agent loop calls.
 *
 * `trusted` is the server-owned planning context. Executors read every
 * readiness-relevant value from it and never from `args`, so a model that sends
 * `ackSafety: true` or a replacement task list changes nothing. Only genuinely
 * model-chosen values (a search query, parts copy) come from `args`.
 *
 * @param {{ retrieve?: Retriever, trusted?: any, sources?: any }} [deps]
 */
export function createToolRegistry({
  retrieve = retrieveRelevantChunksLazily,
  trusted = {},
  sources = null,
} = {}) {
  const tasks = Array.isArray(trusted.tasks) ? trusted.tasks : [];
  const validTaskIds = new Set(tasks.map((task) => task.id));
  const sourceRegistry = sources || createSourceRegistry();

  return {
    extract_repair_tasks: () => ({ tasks }),
    search_repair_docs: (args) => {
      // `taskId` is required so PR 2 can tie each retrieved source to the task
      // it was fetched for. Rejecting an unknown id here keeps that association
      // trustworthy rather than letting the model invent one.
      const taskId = Number(args?.taskId);

      // The rejected value is not echoed: this string is also the owner's
      // activity-log line, and the model knows what it sent.
      if (!validTaskIds.has(taskId)) {
        return Promise.resolve({
          error: `Unknown taskId. Call extract_repair_tasks and use one of: ${
            [...validTaskIds].join(", ") || "(no tasks)"
          }.`,
        });
      }

      return searchRepairDocs(
        { query: args?.query, limit: args?.limit, taskId },
        { retrieve, sources: sourceRegistry }
      );
    },
    // Readiness the model can see mid-run is the SKILL and SAFETY picture only:
    // tool and part rows depend on requirements that do not exist until the
    // finalizer is validated. The authoritative readiness is recomputed
    // server-side after that, and only that copy reaches the browser.
    check_repair_readiness: () =>
      checkRepairReadiness({
        tasks,
        skillLevel: trusted.skillLevel,
        ackSafety: trusted.safetyAcknowledged,
        suggestedDiagnostics: trusted.suggestedDiagnostics,
      }),
    build_owner_checklist: () =>
      buildOwnerChecklist({
        tasks,
        skillLevel: trusted.skillLevel,
        ackSafety: trusted.safetyAcknowledged,
      }),
    draft_handoff_notes: (args) =>
      draftHandoffNotes({
        tasks,
        vehicle: trusted.vehicle,
        partsNeeded: args?.partsNeeded,
        suggestedDiagnostics: trusted.suggestedDiagnostics,
      }),
  };
}
