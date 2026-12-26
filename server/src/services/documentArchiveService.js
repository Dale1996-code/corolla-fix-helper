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
//   - The library generation is the log's largest id. Each archive, restore,
//     or permanent delete appends a row in the same transaction as the change
//     (deletes since migration 010), so the number moves exactly when the
//     library gains or loses a document -- including when the change was made
//     by another process (the CLI while the app runs). The embedding cache keys
//     on it, and every AI request checks against it before it publishes
//     (createSourceGuard, below).
//
// This module imports nothing from the app (no database.js, no config.js):
// every function takes the database handle, so the CLI's dry run can call it on
// a read-only connection.

import { createHash, randomBytes } from "node:crypto";

export const ACTIVE_DOCUMENT_SQL = "documents.archived_at IS NULL";
export const ARCHIVE_ACTIONS = Object.freeze(["archive", "restore"]);

const BATCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
// One archive or restore run. A batch is a label the owner chooses and may
// reuse; an operation id is minted per run, so Undo can name exactly one run.
const OPERATION_PATTERN = /^op-\d{8}T\d{6}Z-[0-9a-f]{8}$/;

/** @param {Date} [date] */
export function createOperationId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `op-${stamp}-${randomBytes(4).toString("hex")}`;
}
const REASON_MAX_LENGTH = 500;

// The migration that gives the log operation ids and delete events. The archive
// command writes only to a database that has it (isArchiveSchemaReady): it never
// upgrades a database itself.
export const ARCHIVE_LOG_EVENTS_MIGRATION = "010_document_archive_log_events";

export const NOT_UPGRADED_MESSAGE =
  "This database is not upgraded to the archive schema (migrations 009 and 010). The archive command never upgrades a database: start the app once against it to upgrade it (take a backup first: npm run backup), then run this again.";

/** Whether the archive log has operation ids (migration 010, or the unmerged revision of 009). */
function hasOperationIds(database) {
  return hasArchiveLog(database) && database.prepare("PRAGMA table_info(document_archive_log)").all().some((column) => column.name === "operation_id");
}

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
 * Whether this database is on the archive schema the archive command writes to
 * (migrations 009 and 010). A database that is not is upgraded by starting the
 * app, never by the archive command.
 *
 * @param {{ prepare: Function }} database
 */
export function isArchiveSchemaReady(database) {
  const hasMigrations = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  return Boolean(
    hasMigrations &&
      hasArchiveSupport(database) &&
      database.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(ARCHIVE_LOG_EVENTS_MIGRATION)
  );
}

/**
 * A number that changes whenever the library loses or regains a document:
 * every archive, restore, and permanent delete appends a log row (migration
 * 010), so the log's largest id moves -- in any process. 0 on a database
 * without the archive log.
 */
export function getLibraryGeneration(database) {
  if (!hasArchiveLog(database)) {
    return 0;
  }

  return Number(database.prepare("SELECT COALESCE(MAX(id), 0) AS generation FROM document_archive_log").get().generation);
}

// --- Consistency boundary for requests that wait on a model -------------------
//
// Ask, the planner, and procedure suggestions read evidence, then WAIT on a
// model, then publish. Another process (the archive command) can commit at any
// point; synchronous JavaScript does not stop it. The contract:
//
//   1. Every change that takes a document out of the library or puts it back --
//      archive, restore, permanent delete -- appends a row to
//      document_archive_log in the same transaction. The log's largest id (the
//      library generation) therefore moves on every such change, in any process.
//   2. A request reads that generation (its watermark) BEFORE it reads any
//      evidence, and notes every document whose passages it retrieved.
//   3. Retrieval's last availability check drops candidates whose document is
//      archived or deleted at that moment (chunkRetrievalService). With
//      reranking it also runs before the pool is built, and the pool is noted
//      here: the reranker orders all of it.
//   4. The result is published only if no noted document has a log event after
//      the watermark and none is archived now -- checked INSIDE the write
//      transaction that hands the result over (SourceGuard.publish), so no
//      process can commit between the check and the hand-off. Nothing is held
//      across a model call; the hand-off is synchronous and short.
//   5. The same check runs without the lock after each model wait (and a
//      rerank), and in the planner before each model call, only to stop early.
//      It cannot catch a change committed during a call. The guarantee is 4.
//
// On a change the whole result is discarded -- dropping a citation would keep
// the passage's influence on the text -- and the owner is asked to try again.
// Nothing calls a model again on its own. The rule is conservative: an archive
// that was restored, or an event before the passage reached the model, still
// discards.

export const SOURCES_CHANGED_MESSAGE =
  "A document this answer was based on was archived, restored, or deleted while the answer was being prepared, so the answer was discarded. Please try again.";

export class SourcesChangedError extends Error {
  /** @param {number[]} documentIds */
  constructor(documentIds) {
    super(SOURCES_CHANGED_MESSAGE);
    this.name = "SourcesChangedError";
    this.code = "sources_changed";
    this.status = 409;
    this.documentIds = documentIds;
  }
}

/** @param {Iterable<unknown>} values */
function positiveIds(values) {
  return [...new Set([...(values || [])].map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
}

/**
 * The given document ids that are no longer in the active library -- archived,
 * or deleted (no row) -- ascending. For ids that came from database rows, such
 * as retrieval candidates.
 *
 * @param {{ prepare: Function }} database
 * @param {Iterable<unknown>} documentIds
 * @returns {number[]}
 */
export function findUnavailableDocumentIds(database, documentIds) {
  const ids = positiveIds(documentIds);

  if (!ids.length) {
    return [];
  }

  const active = new Set(
    database
      .prepare(
        `SELECT id FROM documents WHERE id IN (${ids.map(() => "?").join(", ")})${
          hasArchiveSupport(database) ? " AND archived_at IS NULL" : ""
        }`
      )
      .all(...ids)
      .map((row) => Number(row.id))
  );

  return ids.filter((id) => !active.has(id)).sort((left, right) => left - right);
}

/**
 * One request's consistency guard (the contract above). Create it before the
 * request reads any evidence.
 *
 * @param {{ prepare: Function, exec?: Function }} database
 * @param {{ withTransaction?: <T>(fn: () => T) => T }} [options]
 *   withTransaction: the app's, for publish(); it takes the write lock.
 */
export function createSourceGuard(database, { withTransaction } = {}) {
  const watermark = getLibraryGeneration(database);
  const noted = new Set();

  const changedDocumentIds = () => {
    const ids = [...noted];

    if (!ids.length || !hasArchiveLog(database)) {
      return [];
    }

    const marks = ids.map(() => "?").join(", ");
    const changed = new Set(
      database
        .prepare(`SELECT DISTINCT document_id FROM document_archive_log WHERE id > ? AND document_id IN (${marks})`)
        .all(watermark, ...ids)
        .map((row) => Number(row.document_id))
    );

    // Archived now, whenever it happened: a stale source cannot slip through
    // even if it was archived before the watermark.
    for (const row of database.prepare(`SELECT id FROM documents WHERE archived_at IS NOT NULL AND id IN (${marks})`).all(...ids)) {
      changed.add(Number(row.id));
    }

    return [...changed].sort((left, right) => left - right);
  };

  const assertUnchanged = () => {
    const changed = changedDocumentIds();

    if (changed.length) {
      throw new SourcesChangedError(changed);
    }
  };

  return {
    watermark,
    /**
     * Note the documents of passages the request retrieved (and may show,
     * cite, or hand to a model).
     *
     * @param {Array<{ documentId?: unknown } | null | undefined>} passages
     */
    note(passages) {
      for (const id of positiveIds((Array.isArray(passages) ? passages : []).map((passage) => passage?.documentId))) {
        noted.add(id);
      }
    },
    changedDocumentIds,
    assertUnchanged,
    /**
     * Check, then hand the result over, inside one write transaction: no other
     * process can commit between the two. `handOff` must be synchronous and
     * must not call a model.
     *
     * @template T
     * @param {() => T} handOff
     * @returns {T}
     */
    publish(handOff) {
      if (typeof withTransaction !== "function") {
        throw new TypeError("createSourceGuard needs withTransaction to publish.");
      }

      return withTransaction(() => {
        assertUnchanged();
        return handOff();
      });
    },
  };
}

/**
 * Record a permanent delete in the log. Call it inside the delete's own
 * transaction, before the row is deleted, so the generation moves with it.
 *
 * @param {{ prepare: Function }} database
 * @param {number} documentId
 * @param {{ source?: string, now?: () => Date, newOperationId?: (date: Date) => string }} [options]
 */
export function logDocumentDeletion(database, documentId, { source = "api", now = () => new Date(), newOperationId = createOperationId } = {}) {
  if (!isArchiveSchemaReady(database)) {
    return;
  }

  const document = /** @type {any} */ (
    database.prepare("SELECT file_md5, archive_batch FROM documents WHERE id = ?").get(documentId)
  );

  if (!document) {
    return;
  }

  const { count, digest } = digestDocumentChunks(database, documentId);
  const changedAt = now();
  database
    .prepare(
      `INSERT INTO document_archive_log (document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, operation_id, created_at)
       VALUES (?, 'delete', ?, NULL, ?, ?, ?, ?, ?, ?)`
    )
    .run(documentId, document.archive_batch || null, source, count, digest, document.file_md5 || null, newOperationId(changedAt), changedAt.toISOString());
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

function validateOperation(operation) {
  if (operation === undefined || operation === null || operation === "") {
    return null;
  }

  if (typeof operation !== "string" || !OPERATION_PATTERN.test(operation)) {
    throw new TypeError(`${JSON.stringify(operation)} is not an archive operation id (op-YYYYMMDDTHHMMSSZ-xxxxxxxx).`);
  }

  return operation;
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
 * Validate a whole archive or restore request without touching a database, and
 * return it normalized. planArchiveChange (the preview) and applyArchiveChange
 * both run it, so a request the preview accepts is one apply will accept, up to
 * the state of the library itself (a document deleted in between).
 *
 * @param {{ action?: unknown, documentIds?: unknown, batch?: unknown, operation?: unknown, reason?: unknown }} request
 */
export function validateArchiveRequest({ action, documentIds, batch = null, operation = null, reason = null } = {}) {
  if (typeof action !== "string" || !ARCHIVE_ACTIONS.includes(action)) {
    throw new TypeError(`Unknown action ${JSON.stringify(action)}. Use "archive" or "restore".`);
  }

  const safeBatch = validateBatch(batch);
  const safeOperation = validateOperation(operation);
  const ids = normalizeIds(documentIds);
  const trimmedReason = typeof reason === "string" ? reason.trim() : "";

  if (reason !== null && reason !== undefined && typeof reason !== "string") {
    throw new TypeError("A reason is text.");
  }

  if (trimmedReason.length > REASON_MAX_LENGTH) {
    throw new TypeError(`A reason is at most ${REASON_MAX_LENGTH} characters.`);
  }

  if (action === "archive") {
    if (safeOperation) {
      throw new TypeError("An operation id selects documents to RESTORE; archive takes document ids.");
    }
    if (!ids.length) {
      throw new TypeError("Archive needs document ids (a batch name only labels them).");
    }
    if (!trimmedReason) {
      throw new TypeError("Archiving needs a reason (it is kept in the audit log).");
    }
  } else {
    const selectors = [ids.length > 0, Boolean(safeOperation), Boolean(safeBatch)].filter(Boolean).length;
    if (selectors > 1) {
      throw new TypeError("Restore takes document ids, an operation, or a batch: one of them, not several.");
    }
    if (!selectors) {
      throw new TypeError("Restore needs document ids, an operation, or a batch.");
    }
  }

  return { action, ids, batch: safeBatch, operation: safeOperation, reason: trimmedReason || null };
}

/**
 * What an archive or restore WOULD do. Writes nothing. Each row's status is
 * `archive` / `already_archived` / `restore` / `not_archived` / `missing`.
 *
 * A restore names its documents one of three ways, and only one:
 *   - `documentIds`: exactly these;
 *   - `operation`: exactly the documents that run archived and that are still
 *     archived BY it (a document a later run archived again is left alone);
 *     this is what a printed Undo uses;
 *   - `batch`: every document now archived under that label, whichever run
 *     archived it; the deliberate whole-batch restore.
 *
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ action: string, documentIds?: Array<number|string>, batch?: string|null, operation?: string|null, reason?: string|null }} request
 */
export function planArchiveChange(
  database,
  { action, documentIds, batch = null, operation = null, reason = null } = /** @type {any} */ ({})
) {
  const request = validateArchiveRequest({ action, documentIds, batch, operation, reason });
  const { batch: safeBatch, operation: safeOperation } = request;
  let ids = request.ids;
  const supported = hasArchiveSupport(database);

  if (action === "restore" && safeOperation) {
    // An operation id only means something on the upgraded log. Saying "nothing
    // to restore" there would report success the command could not have had.
    if (!isArchiveSchemaReady(database)) {
      throw new Error(NOT_UPGRADED_MESSAGE);
    }
    ids = database
      .prepare(
        `SELECT log.document_id AS id
         FROM document_archive_log AS log
         JOIN documents ON documents.id = log.document_id
         WHERE log.operation_id = ? AND log.action = 'archive' AND documents.archived_at IS NOT NULL
           AND log.id = (SELECT MAX(latest.id) FROM document_archive_log AS latest
                         WHERE latest.document_id = log.document_id AND latest.action = 'archive')
         ORDER BY log.document_id`
      )
      .all(safeOperation)
      .map((row) => Number(row.id));
  } else if (!ids.length && action === "restore" && safeBatch) {
    ids = supported
      ? database
          .prepare("SELECT id FROM documents WHERE archive_batch = ? AND archived_at IS NOT NULL ORDER BY id")
          .all(safeBatch)
          .map((row) => Number(row.id))
      : [];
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
    operation: safeOperation,
    operationId: /** @type {string | null} */ (null),
    reason: request.reason,
    applied: false,
    migrationPending: !isArchiveSchemaReady(database),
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
 *   operation?: string|null,
 *   withTransaction: <T>(fn: () => T) => T,
 *   now?: () => Date,
 *   newOperationId?: (date: Date) => string,
 * }} request
 */
export function applyArchiveChange(
  database,
  {
    action,
    documentIds,
    batch = null,
    operation = null,
    reason = null,
    source,
    withTransaction,
    now = () => new Date(),
    newOperationId = createOperationId,
  }
) {
  const trimmedReason = validateArchiveRequest({ action, documentIds, batch, operation, reason }).reason || "";

  if (typeof source !== "string" || !source.trim()) {
    throw new TypeError("An archive change needs a source (cli, api, ...).");
  }

  if (typeof withTransaction !== "function") {
    throw new TypeError("applyArchiveChange needs withTransaction.");
  }

  if (!isArchiveSchemaReady(database)) {
    throw new Error(NOT_UPGRADED_MESSAGE);
  }

  return withTransaction(() => {
    // Planned inside the transaction, so what is checked is what is written.
    const plan = planArchiveChange(database, { action, documentIds, batch, operation, reason: trimmedReason || null });
    const missing = plan.rows.filter((row) => row.status === "missing").map((row) => row.documentId);

    if (missing.length) {
      throw new Error(`Document ${missing.join(", ")} not found; nothing was changed.`);
    }

    const changedAt = now();
    const archivedAt = changedAt.toISOString();
    const operationId = newOperationId(changedAt);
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
      INSERT INTO document_archive_log (document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, operation_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        operationId,
        archivedAt
      );
    }

    const changed = plan.rows.some((row) => row.status === "archive" || row.status === "restore");
    return { ...plan, applied: true, operationId: changed ? operationId : null };
  });
}

/**
 * The audit log, newest last.
 *
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {{ documentId?: number, batch?: string, operation?: string, limit?: number }} [filters]
 */
export function listArchiveLog(database, { documentId, batch, operation, limit = 1000 } = {}) {
  // Operation ids are a migration-010 feature, whatever columns an older
  // layout happens to have; checked before the "no log yet" return, so an
  // operation-filtered log never reports an empty success on an old database.
  if (operation && !isArchiveSchemaReady(database)) {
    throw new Error(NOT_UPGRADED_MESSAGE);
  }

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

  const operationIds = hasOperationIds(database);

  if (operation) {
    clauses.push("operation_id = ?");
    params.push(validateOperation(operation));
  }

  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100000) : 1000;
  // A log from before migration 010 has no operation ids: its history is still
  // listed, with none.
  const columns = `id, document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, ${
    operationIds ? "operation_id" : "NULL AS operation_id"
  }, created_at`;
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
    operationId: row.operation_id,
    createdAt: row.created_at,
  }));
}
