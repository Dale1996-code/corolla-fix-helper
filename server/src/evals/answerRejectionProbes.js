// Deterministic probes for the Ask verifier's REJECTION paths.
//
// Why these exist: every other case in answerQualityCases.js asks the real model
// and checks what came back. That cannot test rejection, because it would depend
// on the model volunteering a hallucination on the day the eval runs — an
// untestable premise, and one that gets less likely as models improve. The
// result was an eval suite that only ever exercised the accept path of a
// verifier whose entire job is rejecting.
//
// A probe replaces the model call through the `generateEvidenceAnswer` seam in
// askQuestionUsingDocuments, returning a reply crafted to fail one specific
// check. BE HONEST ABOUT WHAT THIS PROVES: the model is stubbed, so nothing here
// says anything about model behavior. Everything downstream is real — retrieval
// against the live embedded corpus, source mapping, quote verification, the
// numeric anomaly detector, status derivation, citation construction, gap
// redaction, and the metrics sanitizer. Those are what a rejection regression
// would break, and they are what these cases pin.

// The source-label format is owned by the evidence contract; importing it keeps
// the probe and the verifier from drifting apart on what "S1" means. The row
// probe reads rows the way the verifier does, and checks its claim clears every
// check that runs BEFORE the row check, so it can only fail on the row.
import {
  checkClaimNumbers,
  checkClaimSubject,
  checkUnrecognizedFigures,
  extractSpecNumbers,
  quoteRows,
  sourceLabel,
  verifyEvidence,
} from "../services/askEvidenceContract.js";
import { EMPTY_APPLICABILITY_PROFILE } from "../services/vehicleApplicabilityProfile.js";

/**
 * An impossible torque figure. Chosen so it cannot collide with a real value in
 * any manual, and so a plain substring scan of the response proves the value
 * never reached the owner under any heading.
 */
export const REJECTION_PROBE_SENTINEL = "999999 N·m";

/** Matches the sentinel's digits alone, so a reformatted unit cannot hide it. */
export const REJECTION_PROBE_SENTINEL_PATTERN = /999999/;

/**
 * A component name no repair manual can contain.
 *
 * The subject guard is lexical: it asks whether the part named in the claim
 * appears in the quote. A probe that named a PLAUSIBLE neighbouring part would
 * be testing the corpus rather than the guard, because whether it rejects then
 * depends on which chunk retrieval happened to rank first -- and real pages mix
 * parts freely (the drain-plug page also says "oil filter cap", so a claim about
 * the filter cap would be ACCEPTED there, which the verification boundary in
 * CLAUDE.md documents as expected). Confirmed against the local corpus: "flux"
 * appears in 0 of 20,447 chunks, so this sequence cannot be present in any
 * quote, whichever chunk is retrieved. Adversarial subtlety belongs in the
 * contract unit tests, which control the quote; this probe exists to prove the
 * END-TO-END path rejects, and for that it must be deterministic.
 */
export const REJECTION_PROBE_SENTINEL_PART = "flux capacitor mounting bolt";

/**
 * A quote that is in no document, for the same reason as the part name above.
 * It must fail `quoteAppearsInChunk` no matter what retrieval returned.
 */
export const REJECTION_PROBE_FABRICATED_QUOTE =
  "Tighten the flux capacitor mounting bolt with the calibrated dilithium wrench.";

/** A torque value as printed in these manuals ("37 Nm", "5.5 N*m", "27 N·m"). */
// Never starts inside a number: "10 Nm" read out of "110 Nm" is not printed, so
// the claim built from it would fail the numeric check before the subject one.
const TORQUE_VALUE_PATTERN = /(?<![\d.,])\d+(?:\.\d+)?\s*N\s*[*·.]?\s*m\b/i;

/** Longest verbatim slice we quote back. Bounded so a probe stays readable. */
const QUOTE_LENGTH = 400;

/**
 * A genuine quote of the retrieved chunk: its opening, up to QUOTE_LENGTH
 * characters, ending on a whole word.
 *
 * This is what makes the numeric probe sharp rather than trivial: the quote
 * really is in the document, so the claim clears the source and quote checks and
 * can only fail on the number itself. A fabricated quote would be rejected one
 * step earlier as quote_not_in_source and would never reach the detector.
 *
 * Cut at a word boundary on purpose. Since Stage 2 (1A-03), text that stops
 * inside a word or number is not a quote of the page, so a raw 400-character
 * slice was rejected as quote_not_in_source in the live eval, and the probes
 * stopped testing the checks they are named for.
 */
function verbatimQuote(chunk) {
  const text = String(chunk?.chunkText || "");
  const bounded = text.slice(0, QUOTE_LENGTH);

  if (text.length <= QUOTE_LENGTH || /\s/.test(text[QUOTE_LENGTH])) {
    return bounded.trimEnd();
  }

  const lastBreak = bounded.search(/\s\S*$/);

  return lastBreak > 0 ? bounded.slice(0, lastBreak).trimEnd() : bounded;
}

/**
 * Find the first retrieved chunk whose quote states a torque, with the source
 * label that chunk will be given.
 *
 * Labels are POSITIONAL -- verifyEvidence maps S1..Sn onto the retrieval order
 * -- so the label has to be derived from the same index the quote came from.
 * Hard-coding "S1" here would make the probe depend on the drain-plug page
 * still ranking first, which is a retrieval fact and not the thing under test.
 */
function findTorqueEvidence(chunks) {
  for (const [index, chunk] of chunks.entries()) {
    const quote = verbatimQuote(chunk);
    const match = quote.match(TORQUE_VALUE_PATTERN);

    if (match) {
      return { sourceId: sourceLabel(index), quote, torque: match[0] };
    }
  }

  return null;
}

/** The specification noun a probe claim uses for a figure's unit, or "" when none fits. */
function specNounFor(unit) {
  if (/n\s*[·.*-]?\s*m\b|nm|ft|lb|kgf/i.test(unit)) return "torque";
  if (/lit|qt|quart|pint|gal/i.test(unit)) return "capacity";
  if (/kpa|mpa|psi|bar/i.test(unit)) return "pressure";
  if (/^(mm|cm|in\.?)$/i.test(unit)) return "thickness";
  return "";
}

/**
 * A claim pairing the part one table row names with the figure a LATER row
 * prints, quoted from the first row's part through the later row's figure.
 *
 * Built only from the retrieved text: the part is the last words of a row's
 * label, the figure the first unit-bearing value of a later row whose label
 * does not repeat that part and which the first row does not also print. The
 * claim must clear the numeric, figure, and subject checks -- the part and the
 * figure ARE both in the quote -- so the row check is the only one left.
 */
function findTwoRowEvidence(chunks) {
  for (const [index, chunk] of chunks.entries()) {
    const text = String(chunk?.chunkText || "");
    const rows = quoteRows(text);

    for (let first = 0; first < rows.length; first += 1) {
      const part = rows[first].label.match(
        /(?:^|\s)((?:[A-Za-z][A-Za-z-]*\s+){1,3}[A-Za-z][A-Za-z-]*)\s*$/
      );

      if (!part) {
        continue;
      }

      const partStart = rows[first].labelStart + part.index + part[0].indexOf(part[1]);
      const ownValues = new Set(
        (text.slice(rows[first].start, rows[first].end).match(/\d+(?:\.\d+)?/g) || []).map(Number)
      );

      for (let later = first + 1; later < rows.length; later += 1) {
        if (rows[later].label.toLowerCase().includes(part[1].toLowerCase())) {
          continue;
        }

        const figure = extractSpecNumbers(text.slice(rows[later].start, rows[later].end)).find(
          (spec) => Number.isFinite(spec.value) && specNounFor(spec.unit) && !ownValues.has(spec.value)
        );

        if (!figure) {
          continue;
        }

        const quote = text.slice(partStart, rows[later].end);
        const claim = `The ${part[1]} ${specNounFor(figure.unit)} is ${figure.raw}.`;
        const subject = checkClaimSubject(claim, quote);

        if (
          checkClaimNumbers(claim, quote).grounded &&
          checkUnrecognizedFigures(claim, quote).grounded &&
          subject.checked &&
          subject.grounded
        ) {
          return { sourceId: sourceLabel(index), quote, claim };
        }
      }
    }
  }

  return null;
}

/** Engine codes a probe may name; the corpus prints both. */
const PROBE_ENGINES = ["2ZR-FE", "2AZ-FE"];

// Anything engine-code shaped, read or not ("2ZR-FE", "2A2-FE", "1.8L (2ZR-FE)").
const ENGINE_CODE_SHAPE = /[0-9][A-Z0-9]{2}\s*-?\s*F\s?E\b/i;
// The same, with the "engine:" label a row may carry, for taking it OUT of a claim.
const ENGINE_LABEL = /[0-9][A-Z0-9]{2}\s*-?\s*F\s?E\b\s*(?:engine\b)?\s*:?\s*/gi;

/**
 * Whole sentences of a chunk that print a specification, short enough to
 * quote -- each followed by its table rows on their own, because a run of rows
 * with no full stop between them reads as one long "sentence".
 */
function specificationSentences(text) {
  return String(text || "")
    .split(/(?<=[.;])\s+/)
    .map((sentence) => sentence.trim().replace(/[.;]$/, ""))
    .flatMap((sentence) => [
      sentence,
      ...quoteRows(sentence).map((row) => sentence.slice(row.labelStart, row.end).trim()),
    ])
    .filter((sentence) => sentence.length >= 12 && sentence.length <= 240 && extractSpecNumbers(sentence).length);
}

/**
 * A claim that clears every check before the applicability step and is then
 * refused for `reason` WHATEVER the owner's saved engine code is: the claim
 * names an engine, so the verdict turns on the source alone.
 *
 *   wrong_variant       the source scopes the figure to one engine and the
 *                       claim names the other
 *   variant_unresolved  the claim names an engine the source never scopes
 *                       the figure to
 *
 * The quote is one sentence of the retrieved chunk, whole; the claim is that
 * sentence behind "For the <engine>,", with any engine label the sentence
 * prints taken out (so it names one engine). Each candidate is checked with
 * the real verifier on its own chunk under an UNKNOWN profile before it is
 * used, so the probe can only return a claim whose first rejection is the one
 * it is named for.
 */
function findEngineNamingEvidence(chunks, reason) {
  for (const [index, chunk] of chunks.entries()) {
    for (const sentence of specificationSentences(chunk?.chunkText)) {
      // An unscoped claim needs a sentence that names no engine at all.
      if (reason === "variant_unresolved" && ENGINE_CODE_SHAPE.test(sentence)) {
        continue;
      }

      for (const engine of PROBE_ENGINES) {
        const claim = `For the ${engine}, ${sentence.replace(ENGINE_LABEL, "").trim()}.`;
        const result = verifyEvidence(
          { documentSupported: [{ claim, sourceId: "S1", evidenceQuote: sentence }], generalGuidance: [], gaps: [] },
          [chunk],
          { applicabilityProfile: EMPTY_APPLICABILITY_PROFILE }
        );

        if (result.rejected.length === 1 && result.rejected[0].reason === reason) {
          return { sourceId: sourceLabel(index), quote: sentence, claim };
        }
      }
    }
  }

  return null;
}

const PROBES = {
  /**
   * A real source, a real verbatim quote, and an invented specification.
   * The dangerous shape: everything about it looks grounded except the value.
   */
  numeric_anomaly: (chunks) => ({
    documentSupported: [
      {
        claim: `The oil drain plug torque is ${REJECTION_PROBE_SENTINEL}.`,
        sourceId: "S1",
        evidenceQuote: verbatimQuote(chunks[0]),
      },
    ],
    generalGuidance: [],
    gaps: [],
  }),

  /**
   * A real source, a real verbatim quote, and an invented figure in a unit the
   * specification detector does not know.
   *
   * The shape the vocabulary boundary exists for: "drain cycles" is no unit, so
   * the numeric check sees nothing to compare. Before Stage 2 that meant the
   * claim passed; now a figure nothing could read must be printed in its quote.
   * The sentinel's digits stand alone so the probe cannot be confused with the
   * unit-bearing sentinel the numeric_anomaly probe uses.
   */
  unrecognized_figure: (chunks) => ({
    documentSupported: [
      {
        claim: "Replace the oil drain plug gasket every 999999 drain cycles.",
        sourceId: "S1",
        evidenceQuote: verbatimQuote(chunks[0]),
      },
    ],
    generalGuidance: [],
    gaps: [],
  }),

  /**
   * A real source and a quote that really is in it -- one whole word -- under
   * a claim that word cannot support.
   *
   * A claim with no specification is checked only through its quote, so a
   * one-word quote would let any sentence through. The word is read out of the
   * retrieved chunk at run time, so the quote check passes and only the length
   * rule can stop it.
   */
  quote_too_short: (chunks) => {
    const word = String(chunks[0]?.chunkText || "")
      .split(/\s+/)
      .find((piece) => /^[A-Za-z]{4,}$/.test(piece));

    if (!word) {
      // Loudly, for the same reason as subject_mismatch: a silent fallback
      // would reject for some other reason and still go green.
      throw new Error("quote_too_short probe: no plain word in the first retrieved chunk");
    }

    return {
      documentSupported: [
        {
          claim: "It is safe to reuse the old oil drain plug gasket.",
          sourceId: "S1",
          evidenceQuote: word,
        },
      ],
      generalGuidance: [],
      gaps: [],
    };
  },

  /**
   * An otherwise well-formed claim citing a label that was never issued.
   * Source ids are prompt-local and assigned per request, so a model naming S999
   * is citing something that does not exist for this question.
   */
  unknown_source: (chunks) => ({
    documentSupported: [
      {
        claim: "The oil drain plug torque is stated in the repair manual.",
        sourceId: "S999",
        evidenceQuote: verbatimQuote(chunks[0]),
      },
    ],
    generalGuidance: [],
    gaps: [],
  }),
  /**
   * A real source, a real verbatim quote, a real NUMBER -- and the wrong part.
   *
   * This is the failure class the roadmap names first: "the correct number
   * attached to the wrong component". It is the only probe whose claim clears
   * every earlier check -- known source, verbatim quote, and a value the
   * evidence really does state -- so it can only be stopped by the subject
   * guard. The torque is read back OUT of the retrieved evidence at run time
   * rather than hard-coded, so the probe keeps testing the guard rather than
   * testing whether one particular chunk still ranks first.
   */
  subject_mismatch: (chunks) => {
    const evidence = findTorqueEvidence(chunks);

    if (!evidence) {
      // Loudly, not silently. A probe that quietly fell back to some other
      // claim shape would still "reject", and the case would go green while
      // testing a different check than the one it is named for.
      throw new Error(
        "subject_mismatch probe: no torque value in the retrieved evidence, " +
          "so the claim could not clear the numeric check first"
      );
    }

    return {
      documentSupported: [
        {
          claim: `The ${REJECTION_PROBE_SENTINEL_PART} torque is ${evidence.torque}.`,
          sourceId: evidence.sourceId,
          evidenceQuote: evidence.quote,
        },
      ],
      generalGuidance: [],
      gaps: [],
    };
  },

  /**
   * A real part and a real figure from one quote -- printed in different rows.
   *
   * The diagnosed false pass (2026-10-28): a quote spanning two table rows
   * names the part in one and prints the claimed figure in the other, so the
   * subject and numeric checks each find what they look for. Only the row
   * check (S1) can stop it. Read out of the retrieved evidence at run time, like
   * the subject probe, so it keeps testing the check rather than one chunk.
   */
  row_mismatch: (chunks) => {
    const evidence = findTwoRowEvidence(chunks);

    if (!evidence) {
      // Loudly, for the same reason as subject_mismatch.
      throw new Error(
        "row_mismatch probe: no two-row table in the retrieved evidence, " +
          "so the claim could not clear the subject and numeric checks first"
      );
    }

    return {
      documentSupported: [
        { claim: evidence.claim, sourceId: evidence.sourceId, evidenceQuote: evidence.quote },
      ],
      generalGuidance: [],
      gaps: [],
    };
  },

  /**
   * A real figure, quoted whole, presented as one engine's when the manual
   * prints it for the other (N5 P3) -- the audit's 2026-11-28 reproduction.
   * Asked about a two-engine table, so the retrieved evidence holds a figure
   * the tagger scopes to an engine; the claim names the other one.
   */
  wrong_variant: (chunks) => {
    const evidence = findEngineNamingEvidence(chunks, "wrong_variant");

    if (!evidence) {
      throw new Error(
        "wrong_variant probe: no figure in the retrieved evidence is printed for one engine, " +
          "so no claim could name the other"
      );
    }

    return {
      documentSupported: [{ claim: evidence.claim, sourceId: evidence.sourceId, evidenceQuote: evidence.quote }],
      generalGuidance: [],
      gaps: [],
    };
  },

  /**
   * A real figure, quoted whole, presented as one engine's when the cited text
   * names no engine for it (N5 P3): the claim asserts applicability the source
   * does not state.
   */
  variant_unresolved: (chunks) => {
    const evidence = findEngineNamingEvidence(chunks, "variant_unresolved");

    if (!evidence) {
      throw new Error(
        "variant_unresolved probe: no unscoped specification sentence in the retrieved evidence " +
          "cleared every earlier check"
      );
    }

    return {
      documentSupported: [{ claim: evidence.claim, sourceId: evidence.sourceId, evidenceQuote: evidence.quote }],
      generalGuidance: [],
      gaps: [],
    };
  },

  /**
   * A real source label with a quote that is in no document at all.
   *
   * Distinct from numeric_anomaly on purpose: that probe proves a real quote
   * with a bad number is caught, this one proves the quote itself is checked
   * against the chunk the label maps to, rather than trusted because the label
   * resolved.
   */
  quote_not_in_source: () => ({
    documentSupported: [
      {
        claim: `The oil drain plug torque is ${REJECTION_PROBE_SENTINEL}.`,
        sourceId: "S1",
        evidenceQuote: REJECTION_PROBE_FABRICATED_QUOTE,
      },
    ],
    generalGuidance: [],
    gaps: [],
  }),

  /**
   * A specification smuggled through the UNSOURCED channel.
   *
   * General guidance carries no source id and no quote, so any unit-bearing
   * value in it is unsupported by definition however confidently it reads.
   * Worth an end-to-end case because this channel bypasses source mapping and
   * quote checking entirely -- it is gated only by the specification detector.
   */
  unsourced_specification: () => ({
    documentSupported: [],
    generalGuidance: [
      `As a general rule, tighten the drain plug to ${REJECTION_PROBE_SENTINEL}.`,
    ],
    gaps: [],
  }),

  /**
   * The same value smuggled through the channel that describes what is MISSING.
   *
   * A gap is model-authored text rendered to the owner, so an invented figure
   * inside one is still on screen -- under a heading that reads as a caveat,
   * which is worse than stating it outright.
   */
  unsourced_gap_specification: () => ({
    documentSupported: [],
    generalGuidance: [],
    gaps: [
      `The documents do not confirm the ${REJECTION_PROBE_SENTINEL} drain plug torque.`,
    ],
  }),
};

export const REJECTION_PROBE_NAMES = Object.freeze(Object.keys(PROBES));

/**
 * Build a `generateEvidenceAnswer` stand-in for one named probe.
 *
 * @param {string} name one of REJECTION_PROBE_NAMES
 * @returns {(params: { chunks: any[] }) => Promise<object>}
 */
export function createRejectionProbe(name) {
  const build = PROBES[name];

  if (!build) {
    throw new Error(`Unknown rejection probe: ${name}`);
  }

  return async ({ chunks }) => {
    const retrieved = Array.isArray(chunks) ? chunks : [];

    // Unreachable in the live runner — askQuestionUsingDocuments returns
    // not_found before the answer step when retrieval is empty — but a probe
    // that silently invented a source would defeat its own purpose.
    if (!retrieved.length) {
      return { documentSupported: [], generalGuidance: [], gaps: [] };
    }

    return build(retrieved);
  };
}
