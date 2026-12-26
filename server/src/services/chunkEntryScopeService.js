// The stored applicability scope of retrieved chunks, for the Ask verifier
// (N5 P3).
//
// P2 stores, for each chunk, the scope in effect at its first word
// (`scope_at_start`, `scope_version`; migration 008). That is how a chunk that
// names no engine itself still knows it sits on page 2 of a 2AZ-FE article.
// Only the verifier reads it, and only to REJECT more: retrieval still selects
// and ranks without it (applicabilityNotEnforced.test.js keeps scope columns out
// of chunkRetrievalService), so the chunks and the text the model is shown are
// exactly what they were.
//
// Read by chunk id, after retrieval, rather than added to retrieval's queries:
// the embedding cache and both retrieval paths stay untouched, and a failure
// here costs only the stored scope, never the answer.

import { db } from "../database.js";

let warnedUnreadable = false;

/**
 * Stored entry scopes for some chunk ids.
 *
 * A chunk saved before P2, or before the backfill ran, has NULL columns and is
 * simply absent. If the columns cannot be read at all (a database the
 * migration has not reached), every chunk is absent and one fixed warning is
 * logged; the verifier then judges each chunk by its own text alone.
 *
 * @param {Array<number | string | null | undefined>} chunkIds
 * @returns {Map<number, { scopeAtStart: string | null, scopeVersion: string | null }>}
 */
export function loadChunkEntryScopes(chunkIds) {
  const ids = [...new Set((chunkIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  /** @type {Map<number, { scopeAtStart: string | null, scopeVersion: string | null }>} */
  const scopes = new Map();

  if (!ids.length) {
    return scopes;
  }

  try {
    const rows = db
      .prepare(
        `SELECT id, scope_at_start, scope_version FROM document_chunks WHERE id IN (${ids.map(() => "?").join(", ")})`
      )
      .all(...ids);

    for (const row of rows) {
      scopes.set(Number(row.id), {
        scopeAtStart: typeof row.scope_at_start === "string" ? row.scope_at_start : null,
        scopeVersion: typeof row.scope_version === "string" ? row.scope_version : null,
      });
    }
  } catch {
    if (!warnedUnreadable) {
      warnedUnreadable = true;
      console.warn("Stored chunk applicability scopes could not be read; Ask judges each chunk by its own text.");
    }
  }

  return scopes;
}

/**
 * Copies of the retrieved chunks carrying their stored entry scope as two
 * plain fields (`scopeAtStart`, `scopeVersion`), which verifyEvidence reads.
 * Plain fields so an answer capture keeps them for offline replay; the model
 * context is built from other fields and does not change.
 *
 * @param {any[]} chunks
 * @param {(ids: any[]) => Map<number, { scopeAtStart: string | null, scopeVersion: string | null }>} [load]
 */
export function withChunkEntryScopes(chunks, load = loadChunkEntryScopes) {
  const list = Array.isArray(chunks) ? chunks : [];
  let scopes;

  try {
    scopes = load(list.map((chunk) => chunk?.chunkId));
  } catch {
    scopes = new Map();
  }

  return list.map((chunk) => {
    const stored = scopes.get(Number(chunk?.chunkId));
    return { ...chunk, scopeAtStart: stored?.scopeAtStart ?? null, scopeVersion: stored?.scopeVersion ?? null };
  });
}
