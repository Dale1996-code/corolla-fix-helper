// Soft archive for the document library (library cleanup, 2026-11-29).
//
// An archived document leaves every path that SELECTS evidence or lists the
// active library -- keyword retrieval, the embedding cache, hybrid retrieval
// (and so Ask, the planner, and procedure suggestions), document search and the
// pickers, the Documents list, and the dashboard -- but nothing about it is
// deleted or rewritten. Its row, chunks, embeddings, N5 scope columns, tags,
// summaries, links, provenance rows, and stored PDF stay exactly as they were;
// only `documents.archived_at` / `archived_reason` / `archive_batch` change, so
// restore is exact by construction, and every change is journalled in
// `document_archive_log` with a digest of the document's chunk rows, which
// restore re-checks.
//
// Two properties the rest of the app relies on:
//
//   - The predicate is ONE expression, ACTIVE_DOCUMENT_SQL. Every
//     evidence-selection query applies it; documentArchiveCoverage.test.js
//     fails if a new chunk query forgets.
//   - The library generation is the log's largest id. Each archive or restore
//     appends a row in the same transaction as the change, so the number moves
//     exactly when the active set moves -- including when the change was made
//     by another process (the CLI while the app runs). The embedding cache keys
//     on it, so a running server can never keep serving an archived chunk.
//
// This module imports nothing from the app (no database.js, no config.js):
// every function takes the database handle, so the CLI's dry run can call it on
// a read-only connection.

import { createHash } from "node:crypto";

export const ACTIVE_DOCUMENT_SQL = "documents.archived_at IS NULL";
export const ARCHIVE_ACTIONS = Object.freeze(["archive", "restore"]);

const BATCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const REASON_MAX_LENGTH = 500;

/**
 * One document's line in an archive plan or result.
 *
 * @typedef {{
 *   documentId: number,
 *   title: string | null,
 *   status: string,
 *   chunkCount: number,
 *   archivedAt?: string | null,
 *   archiveBatch?: string | null,
 *   fileMd5?: string | null,
 *   chunkDigestMatches?: boolean | null,
 * }} ArchivePlanRow
 */

/**
 * Whether this database has migration 009 (a pre-009 copy reads every document as active).
 *
 * @param {{ prepare: Function }} database
 */
export function hasArchiveSupport(database) {
  return database
    .prepare("PRAGMA table_info(documents)")
    .all()
    .some((column) => column.name === "archived_at");
}

/**
 * The active-document predicate for a tool that may read a snapshot taken
 * before migration 009 (the planner corpus survey, the eval preconditions):
 * ACTIVE_DOCUMENT_SQL on the given alias where the column exists, and "1 = 1"
 * (every document active, which is what such a database means) where it does
 * not. The app's own queries use ACTIVE_DOCUMENT_SQL directly: its database is
 * always migrated.
 *
 * @param {{ prepare: Function }} database
 * @param {string} [alias]
 */
export function activeDocumentSqlFor(database, alias = "documents") {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) {
    throw new TypeError(`Bad table alias ${JSON.stringify(alias)}.`);
  }

  return hasArchiveSupport(database) ? `${alias}.archived_at IS NULL` : "1 = 1";
}

function hasArchiveLog(database) {
  return Boolean(
    database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_archive_log'").get()
  );
}

/**
 * A number that changes whenever the set of active documents changes. 0 on a
 * database without the archive log.
 */
export function getLibraryGeneration(database) {
  if (!hasArchiveLog(database)) {
    return 0;
  }

  return Number(database.prepare("SELECT COALESCE(MAX(id), 0) AS generation FROM document_archive_log").get().generation);
}

// The chunk columns that ARE the evidence: identity, position, text, and the
// embedding with its version. The N5 scope columns are left out on purpose:
// they are derived from the text and a backfill under a newer tagger may
// rewrite them while a document is archived, which is not a change to the
// document. (Naming the columns also keeps this module out of the N5 guard
// against reading scope: applicabilityNotEnforced.test.js.)
const DIGEST_COLUMNS = ["id", "page_number", "chunk_index", "chunk_text", "embedding", "embedding_version"];

/**
 * SHA-256 over the evidence columns of every chunk row of one document, in id
 * order. Embedding BLOBs are hashed as bytes. Restore compares this with the
 * digest logged at archive time.
 */
export function digestDocumentChunks(database, documentId) {
  const hash = createHash("sha256");
  let count = 0;

  for (const row of database
    .prepare(`SELECT ${DIGEST_COLUMNS.join(", ")} FROM document_chunks WHERE document_id = ? ORDER BY id`)
    .iterate(documentId)) {
    count += 1;
    for (const key of DIGEST_COLUMNS) {
      const value = row[key];
      hash.update(`${key}\u0000`);
      hash.update(value instanceof Uint8Array ? Buffer.from(value) : JSON.stringify(value ?? null));
      hash.update("\u0000");
    }
  }

  return { count, digest: hash.digest("hex") };
}

function normalizeIds(documentIds) {
  if (documentIds === undefined || documentIds === null) {
    return [];
  }

  if (!Array.isArray(documentIds)) {
    throw new TypeError("documentIds must be an array of positive whole numbers.");
  }

  const seen = new Set();
  const ids = [];

  for (const value of documentIds) {
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new TypeError(`Document id ${JSON.stringify(value)} is not a positive whole number.`);
    }

    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
}

function validateBatch(batch) {
  if (batch === undefined || batch === null || batch === "") {
    return null;
  }

  if (typeof batch !== "string" || !BATCH_PATTERN.test(batch)) {
    throw new TypeError(
      "A batch name is 1-80 characters: letters, digits, and . _ : - (starting with a letter or digit)."
    );
  }

  return batch;
}

/**
 * What an archive or restore WOULD do. Writes nothing. Each row's status is
 * `archive` / `already_archived` / `restore` / `not_archived` / `missing`.
 *
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ action: string, documentIds?: Array<number|string>, batch?: string|null, reason?: string|null }} request
 */
export function planArchiveChange(database, { action, documentIds, batch = null, reason = null } = /** @type {any} */ ({})) {
  if (!ARCHIVE_ACTIONS.includes(action)) {
    throw new TypeError(`Unknown action ${JSON.stringify(action)}. Use "archive" or "restore".`);
  }

  const safeBatch = validateBatch(batch);
  let ids = normalizeIds(documentIds);
  const supported = hasArchiveSupport(database);

  if (!ids.length && action === "restore" && safeBatch) {
    ids = supported
      ? database
          .prepare("SELECT id FROM documents WHERE archive_batch = ? AND archived_at IS NOT NULL ORDER BY id")
          .all(safeBatch)
          .map((row) => Number(row.id))
      : [];
  } else if (!ids.length) {
    throw new TypeError(
      action === "archive"
        ? "Archive needs document ids (a batch name only labels them)."
        : "Restore needs document ids or a batch."
    );
  }

  const select = database.prepare(
    `SELECT id, title, file_md5, ${supported ? "archived_at, archive_batch" : "NULL AS archived_at, NULL AS archive_batch"}
     FROM documents WHERE id = ?`
  );
  const countChunks = database.prepare("SELECT COUNT(*) AS count FROM document_chunks WHERE document_id = ?");
  /** @type {ArchivePlanRow[]} */
  const rows = ids.map((documentId) => {
    const document = /** @type {any} */ (select.get(documentId));

    if (!document) {
      return { documentId, title: null, status: "missing", chunkCount: 0 };
    }

    const archived = Boolean(document.archived_at);
    const status = action === "archive" ? (archived ? "already_archived" : "archive") : archived ? "restore" : "not_archived";

    return {
      documentId,
      title: document.title,
      status,
      chunkCount: Number(/** @type {any} */ (countChunks.get(documentId)).count),
      archivedAt: document.archived_at || null,
      archiveBatch: document.archive_batch || null,
      fileMd5: document.file_md5 || null,
    };
  });

  const counts = {};
  for (const row of rows) {
    counts[row.status] = (counts[row.status] || 0) + 1;
  }

  return {
    action,
    batch: safeBatch,
    reason: typeof reason === "string" && reason.trim() ? reason.trim() : null,
    applied: false,
    migrationPending: !supported,
    rows,
    counts,
  };
}

/**
 * Archive or restore, all-or-nothing. A request naming a missing document
 * changes nothing. Documents already in the requested state are skipped (and
 * not logged), so a repeated run is a no-op. Must be given the app's
 * `withTransaction` (or an equivalent for another connection).
 *
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{
 *   action: string,
 *   documentIds?: Array<number|string>,
 *   batch?: string|null,
 *   reason?: string|null,
 *   source: string,
 *   withTransaction: <T>(fn: () => T) => T,
 *   now?: () => Date,
 * }} request
 */
export function applyArchiveChange(database, { action, documentIds, batch = null, reason = null, source, withTransaction, now = () => new Date() }) {
  const trimmedReason = typeof reason === "string" ? reason.trim() : "";

  if (action === "archive" && !trimmedReason) {
    throw new TypeError("Archiving needs a reason (it is kept in the audit log).");
  }

  if (trimmedReason.length > REASON_MAX_LENGTH) {
    throw new TypeError(`A reason is at most ${REASON_MAX_LENGTH} characters.`);
  }

  if (typeof source !== "string" || !source.trim()) {
    throw new TypeError("An archive change needs a source (cli, api, ...).");
  }

  if (typeof withTransaction !== "function") {
    throw new TypeError("applyArchiveChange needs withTransaction.");
  }

  if (!hasArchiveSupport(database)) {
    throw new Error("This database has no archive columns yet (migration 009). Initialize it first.");
  }

  return withTransaction(() => {
    // Planned inside the transaction, so what is checked is what is written.
    const plan = planArchiveChange(database, { action, documentIds, batch, reason: trimmedReason || null });
    const missing = plan.rows.filter((row) => row.status === "missing").map((row) => row.documentId);

    if (missing.length) {
      throw new Error(`Document ${missing.join(", ")} not found; nothing was changed.`);
    }

    const archivedAt = now().toISOString();
    const archiveRow = database.prepare(
      "UPDATE documents SET archived_at = ?, archived_reason = ?, archive_batch = ? WHERE id = ? AND archived_at IS NULL"
    );
    const restoreRow = database.prepare(
      "UPDATE documents SET archived_at = NULL, archived_reason = NULL, archive_batch = NULL WHERE id = ? AND archived_at IS NOT NULL"
    );
    const lastArchiveDigest = database.prepare(
      "SELECT chunk_digest FROM document_archive_log WHERE document_id = ? AND action = 'archive' ORDER BY id DESC LIMIT 1"
    );
    const insertLog = database.prepare(`
      INSERT INTO document_archive_log (document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const row of plan.rows) {
      if (row.status !== "archive" && row.status !== "restore") {
        continue;
      }

      const { count, digest } = digestDocumentChunks(database, row.documentId);

      if (row.status === "archive") {
        archiveRow.run(archivedAt, trimmedReason, plan.batch, row.documentId);
      } else {
        const previous = lastArchiveDigest.get(row.documentId);
        row.chunkDigestMatches = previous ? previous.chunk_digest === digest : null;
        restoreRow.run(row.documentId);
      }

      insertLog.run(
        row.documentId,
        row.status,
        row.status === "archive" ? plan.batch : row.archiveBatch,
        trimmedReason || null,
        source.trim(),
        count,
        digest,
        row.fileMd5,
        archivedAt
      );
    }

    return { ...plan, applied: true };
  });
}

/**
 * The audit log, newest last.
 *
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ documentId?: number, batch?: string, limit?: number }} [filters]
 */
export function listArchiveLog(database, { documentId, batch, limit = 1000 } = {}) {
  if (!hasArchiveLog(database)) {
    return [];
  }

  const clauses = [];
  const params = [];

  if (documentId !== undefined && documentId !== null) {
    clauses.push("document_id = ?");
    params.push(Number(documentId));
  }

  if (batch) {
    clauses.push("batch = ?");
    params.push(validateBatch(batch));
  }

  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100000) : 1000;
  const columns = "id, document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, created_at";
  const rows = database
    .prepare(
      `SELECT ${columns} FROM (
         SELECT ${columns} FROM document_archive_log ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
         ORDER BY id DESC LIMIT ?
       ) ORDER BY id ASC`
    )
    .all(...params, safeLimit);

  return rows.map((row) => ({
    id: Number(row.id),
    documentId: Number(row.document_id),
    action: row.action,
    batch: row.batch,
    reason: row.reason,
    source: row.source,
    chunkCount: Number(row.chunk_count),
    chunkDigest: row.chunk_digest,
    fileMd5: row.file_md5,
    createdAt: row.created_at,
  }));
}
