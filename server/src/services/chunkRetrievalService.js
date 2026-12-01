import { db } from "../database.js";
import { config } from "../config.js";
import {
  cosineSimilarity,
  createOpenAiEmbedding,
  loadChunkEmbeddingCache,
  vectorMagnitude,
} from "./chunkEmbeddingService.js";
import { rerankChunks } from "./chunkRerankService.js";
import { getDocumentContentGroupKey } from "./documentContentIdentity.js";
import { ACTIVE_DOCUMENT_SQL, findUnavailableDocumentIds } from "./documentArchiveService.js";
import { diversifyRankedChunks } from "./retrievalDiversity.js";

const RECIPROCAL_RANK_K = 60;

// Cosine-similarity floor below which a chunk is not considered semantically
// relevant. Exported because aiAnswerService applies the SAME floor to the top
// chunk when deciding whether there is any semantic evidence to answer from --
// it previously hardcoded its own `>= 0.2`, so the two could drift apart
// silently. This value is still UNCALIBRATED; when it is calibrated against
// real positive/negative pairs, this is the single number to change.
export const MINIMUM_SEMANTIC_SCORE = 0.2;

export function tokenizeQuestion(question) {
  if (typeof question !== "string") {
    return [];
  }

  const uniqueTerms = new Set();
  const normalizedTerms = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);

  for (const term of normalizedTerms) {
    uniqueTerms.add(term);
  }

  return [...uniqueTerms];
}

function scoreChunkForTerms(row, terms) {
  const chunkText = (row.chunk_text || row.chunkText || "").toLowerCase();
  const title = (row.title || row.documentTitle || "").toLowerCase();
  const filename = (row.original_filename || row.originalFilename || "").toLowerCase();
  const system = (row.system || "").toLowerCase();

  let score = 0;
  let matchedTerms = 0;
  let chunkMatchedTerms = 0;

  for (const term of terms) {
    let termMatched = false;

    if (chunkText.includes(term)) {
      score += 6;
      termMatched = true;
      chunkMatchedTerms += 1;
    }

    if (title.includes(term)) {
      score += 2;
      termMatched = true;
    }

    if (filename.includes(term)) {
      score += 1;
      termMatched = true;
    }

    if (system.includes(term)) {
      score += 1;
      termMatched = true;
    }

    if (termMatched) {
      matchedTerms += 1;
    }
  }

  return {
    score,
    matchedTerms,
    chunkMatchedTerms,
  };
}

function compareKeywordResults(left, right) {
  if (right.relevanceScore !== left.relevanceScore) {
    return right.relevanceScore - left.relevanceScore;
  }

  if (right.matchedTerms !== left.matchedTerms) {
    return right.matchedTerms - left.matchedTerms;
  }

  if (left.documentId !== right.documentId) {
    return left.documentId - right.documentId;
  }

  if (left.pageNumber !== right.pageNumber) {
    return left.pageNumber - right.pageNumber;
  }

  return left.chunkIndex - right.chunkIndex;
}

function compareChunkOrder(left, right) {
  if (left.documentId !== right.documentId) {
    return left.documentId - right.documentId;
  }

  if (left.pageNumber !== right.pageNumber) {
    return left.pageNumber - right.pageNumber;
  }

  return left.chunkIndex - right.chunkIndex;
}

function normalizeKeywordResult(row, terms) {
  const { score, matchedTerms, chunkMatchedTerms } = scoreChunkForTerms(row, terms);

  return {
    chunkId: row.id ?? row.chunkId,
    documentId: row.document_id ?? row.documentId,
    pageNumber: row.page_number ?? row.pageNumber,
    chunkIndex: row.chunk_index ?? row.chunkIndex,
    chunkText: row.chunk_text ?? row.chunkText,
    documentTitle: row.title ?? row.documentTitle,
    originalFilename: row.original_filename ?? row.originalFilename,
    system: row.system,
    relevanceScore: score,
    keywordScore: score,
    matchedTerms,
    chunkMatchedTerms,
    totalQueryTerms: terms.length,
    retrievalMode: "keyword",
  };
}

// Retrieval's availability check (documentArchiveService.js, "Consistency
// boundary", 3). The last one before selection, so nothing retrieval returns
// was archived or deleted at that check: not during the query-embedding wait,
// not between the vector-cache read and the keyword read (another process can
// commit between any two statements), not during a rerank. The freed slots are
// refilled by the selection step from the remaining candidates.
function withoutUnavailableDocuments(candidates) {
  const unavailable = new Set(findUnavailableDocumentIds(db, candidates.map((candidate) => candidate.documentId)));
  return unavailable.size ? candidates.filter((candidate) => !unavailable.has(Number(candidate.documentId))) : candidates;
}

function getSafeLimit(limit) {
  return Math.max(1, Number(limit) || 8);
}

/**
 * Final selection step, shared by both retrieval modes.
 *
 * Applied LAST, over the full ranked list and after any reranking, so it is a
 * selection over the best available relevance order rather than a filter that
 * hides candidates from the ranker. `maxChunksPerSource` is injectable so tests
 * and evals can measure the same query with the safeguard on and off.
 *
 * Note this is deliberately NOT applied to `/api/search/*`. Those endpoints rank
 * whole documents, symptoms, procedures, and notes -- one row per record -- so
 * one record structurally cannot occupy several slots and a chunk-level
 * diversity rule would have nothing to act on there.
 */
function selectDiverseResults(rankedChunks, { limit, maxChunksPerSource }) {
  return diversifyRankedChunks(rankedChunks, {
    limit: getSafeLimit(limit),
    maxPerSource: maxChunksPerSource,
    resolveSourceKey: (chunk) => getDocumentContentGroupKey(chunk.documentId),
  });
}

export function retrieveKeywordChunks(
  question,
  { limit = 8, maxChunksPerSource = config.retrievalMaxChunksPerSource } = {}
) {
  const terms = tokenizeQuestion(question);

  if (!terms.length) {
    return [];
  }

  const rows = db
    .prepare(`
      SELECT
        document_chunks.id,
        document_chunks.document_id,
        document_chunks.page_number,
        document_chunks.chunk_index,
        document_chunks.chunk_text,
        documents.title,
        documents.original_filename,
        documents.system
      FROM document_chunks
      JOIN documents ON documents.id = document_chunks.document_id
      WHERE ${ACTIVE_DOCUMENT_SQL}
    `)
    .all();

  const scored = rows
    .map((row) => normalizeKeywordResult(row, terms))
    .filter((result) => result.relevanceScore > 0)
    .sort(compareKeywordResults);

  return selectDiverseResults(scored, { limit, maxChunksPerSource });
}

// Keyword candidates for hybrid retrieval. Keyword ranking runs over EVERY
// chunk regardless of embedding state: chunks not embedded yet (embedding IS
// NULL) so newly uploaded PDFs are findable before embed:backfill runs, and
// chunks embedded at a stale version so a model/dimension change never makes
// valid documents vanish from Ask. The embedding version only gates semantic
// ranking (loadChunkEmbeddingCache), never keyword matching.
function retrieveKeywordCandidates(terms) {
  const rows = db
    .prepare(`
      SELECT
        document_chunks.id,
        document_chunks.document_id,
        document_chunks.page_number,
        document_chunks.chunk_index,
        document_chunks.chunk_text,
        documents.title,
        documents.original_filename,
        documents.system
      FROM document_chunks
      JOIN documents ON documents.id = document_chunks.document_id
      WHERE ${ACTIVE_DOCUMENT_SQL}
    `)
    .all();

  return rows
    .map((row) => normalizeKeywordResult(row, terms))
    .filter((result) => result.keywordScore > 0)
    .sort(compareKeywordResults);
}

function assertQueryEmbedding(queryEmbedding) {
  if (!queryEmbedding || queryEmbedding.length !== config.openAiEmbeddingDimensions) {
    throw new Error(
      `Query embedding must have ${config.openAiEmbeddingDimensions} dimensions.`
    );
  }
}

function addRankedCandidate(candidates, row, scorePatch) {
  const key = String(row.chunkId);
  const existing = candidates.get(key) || {
    ...row,
    relevanceScore: 0,
    keywordScore: 0,
    semanticScore: 0,
    hybridScore: 0,
    matchedTerms: 0,
    chunkMatchedTerms: 0,
    totalQueryTerms: 0,
    retrievalMode: "hybrid",
  };

  candidates.set(key, {
    ...existing,
    ...scorePatch,
    relevanceScore: Math.max(
      existing.relevanceScore || 0,
      scorePatch.hybridScore || 0,
      scorePatch.keywordScore || 0
    ),
    hybridScore: (existing.hybridScore || 0) + (scorePatch.hybridScore || 0),
  });
}

async function retrieveHybridChunks(
  question,
  {
    limit = 8,
    createQueryEmbedding = createOpenAiEmbedding,
    rerankEnabled = config.rerankEnabled,
    rerankCandidateLimit = config.rerankCandidateLimit,
    rerank = rerankChunks,
    maxChunksPerSource = config.retrievalMaxChunksPerSource,
    loadEmbeddingCache = loadChunkEmbeddingCache,
    // The calling request's consistency guard (documentArchiveService.js), when
    // it has one: the rerank pool is noted in it, because the reranker sees and
    // orders every candidate in the pool, not only the ones returned.
    sourceGuard = null,
  } = {}
) {
  const terms = tokenizeQuestion(question);

  if (!terms.length) {
    return [];
  }

  // Semantic ranking only runs when there are usable (current-version)
  // embeddings. With none yet, retrieval falls back to keyword-only results
  // instead of returning nothing, and the embedding API is never called.
  let vectorRanked = [];
  if (loadEmbeddingCache().length) {
    const queryEmbedding = await createQueryEmbedding(question);
    assertQueryEmbedding(queryEmbedding);

    // Read the cache AFTER the wait, not before, so a document restored while
    // the question was embedded is searched. The cache is keyed on the library
    // generation, so this is free when nothing changed. (An archive during the
    // wait, or between this read and the keyword read, is removed by the
    // hand-off filter at the end.)
    const cacheRows = loadEmbeddingCache();
    const queryMagnitude = vectorMagnitude(queryEmbedding);
    vectorRanked = cacheRows
      .map((row) => ({
        ...row,
        semanticScore: cosineSimilarity(
          queryEmbedding,
          queryMagnitude,
          row.embedding,
          row.embeddingMagnitude
        ),
      }))
      .filter((row) => row.semanticScore > 0)
      .sort((left, right) => {
        if (right.semanticScore !== left.semanticScore) {
          return right.semanticScore - left.semanticScore;
        }

        return compareChunkOrder(left, right);
      });
  }

  // Keyword candidates include unembedded chunks, so newly uploaded PDFs are
  // findable immediately. Semantic matches still outrank keyword-only chunks
  // through the reciprocal-rank fusion below.
  const keywordRanked = retrieveKeywordCandidates(terms);

  const candidates = new Map();

  for (let index = 0; index < vectorRanked.length; index += 1) {
    const row = vectorRanked[index];
    addRankedCandidate(candidates, row, {
      semanticRank: index + 1,
      semanticScore: row.semanticScore,
      hybridScore: 1 / (RECIPROCAL_RANK_K + index + 1),
    });
  }

  for (let index = 0; index < keywordRanked.length; index += 1) {
    const row = keywordRanked[index];
    addRankedCandidate(candidates, row, {
      keywordRank: index + 1,
      keywordScore: row.keywordScore,
      matchedTerms: row.matchedTerms,
      chunkMatchedTerms: row.chunkMatchedTerms,
      totalQueryTerms: row.totalQueryTerms,
      hybridScore: 1 / (RECIPROCAL_RANK_K + index + 1),
    });
  }

  const fused = [...candidates.values()]
    .filter(
      (candidate) =>
        candidate.keywordScore > 0 || candidate.semanticScore >= MINIMUM_SEMANTIC_SCORE
    )
    .sort((left, right) => {
      if (right.hybridScore !== left.hybridScore) {
        return right.hybridScore - left.hybridScore;
      }

      if (right.semanticScore !== left.semanticScore) {
        return right.semanticScore - left.semanticScore;
      }

      if (right.keywordScore !== left.keywordScore) {
        return right.keywordScore - left.keywordScore;
      }

      return compareChunkOrder(left, right);
    });

  const safeLimit = getSafeLimit(limit);

  // Optional second pass: when reranking is off (the default) this returns the
  // fusion order unchanged. When on, over-fetch a wider candidate pool, let the
  // reranker reorder it, then slice to the requested limit. Any reranker failure
  // is handled inside rerank() by returning the pool untouched, so this never
  // breaks a working Ask request.
  const available = withoutUnavailableDocuments(fused);

  if (!rerankEnabled) {
    return selectDiverseResults(available, { limit: safeLimit, maxChunksPerSource });
  }

  // The pool is built from available candidates only, so the reranker is never
  // shown a passage that was already archived or deleted.
  const poolSize = Math.max(safeLimit, getSafeLimit(rerankCandidateLimit));
  const candidatePool = available.slice(0, poolSize);
  sourceGuard?.note(candidatePool);
  const reordered = await rerank(question, candidatePool);

  // The rerank call is a wait. Every pool document shaped the order, returned
  // or not, so if any changed during the wait the ranking is rejected with the
  // request -- before the answer model is paid for. Without a guard (a direct
  // caller), the hand-off filter below still keeps unavailable documents out.
  // A document RESTORED during this wait was not in the pool and is not added:
  // that would need another (paid) rerank.
  sourceGuard?.assertUnchanged();
  const stillActive = withoutUnavailableDocuments(Array.isArray(reordered) ? reordered : candidatePool);

  // Diversify AFTER reranking: the reranker sees the whole pool and produces the
  // best relevance order it can, and diversity then selects from that order.
  // Doing it the other way round would hide candidates from the reranker.
  return selectDiverseResults(stillActive, {
    limit: safeLimit,
    maxChunksPerSource,
  });
}

export async function retrieveRelevantChunks(question, options = {}) {
  if (options.mode === "keyword") {
    return retrieveKeywordChunks(question, options);
  }

  return retrieveHybridChunks(question, options);
}
