import { existsSync, readFileSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { db, withTransaction } from "../database.js";
import {
  getTagsForDocuments,
  listAllTags,
  pruneOrphanTags,
  setDocumentTags,
} from "./documentTagService.js";
import { rebuildDocumentChunksFromPages } from "./documentChunkService.js";
import { clearChunkEmbeddingCache } from "./chunkEmbeddingService.js";
import { ACTIVE_DOCUMENT_SQL, applyArchiveChange, logDocumentDeletion } from "./documentArchiveService.js";
import { extractPdfData } from "./pdfService.js";
import { getVehicleId } from "./vehicleService.js";
import {
  createStoredFilename,
  deriveTitleFromFilename,
} from "../utils/sanitizeFilename.js";
import { md5Hex } from "../utils/fileMd5.js";

/**
 * Resolve the on-disk path for a document's stored file.
 *
 * Returns `{ safeFileName, absoluteFilePath }`, or `null` when the document has
 * no usable filename reference. `path.basename` guards against directory
 * traversal from the stored value.
 */
export function resolveStoredFilePath(document) {
  const fileName =
    document.stored_filename || path.basename(document.file_path || "");

  if (!fileName) {
    return null;
  }

  const safeFileName = path.basename(fileName);

  return {
    safeFileName,
    absoluteFilePath: path.join(config.uploadsDir, safeFileName),
  };
}

/**
 * Can this document's stored PDF actually be opened right now?
 *
 * Answers the same question `GET /api/documents/:id/file` answers, but ahead of
 * time, so a source card can offer an "open" action only when the file behind it
 * really exists. It reproduces that route's three failure exits: no row, no
 * usable filename reference, and no file on disk.
 *
 * Synchronous on purpose: it is called once per cited document (at most a
 * handful per Ask request) from a code path that shapes citations synchronously.
 *
 * Fails CLOSED. `true` is a positive claim — "this source can be opened" — and
 * the only thing entitled to make it is a completed check of all three
 * conditions. Returning `true` from a catch block would assert availability the
 * server never established, which is exactly the broken evidence contract this
 * flag exists to prevent; the caller would render an inviting link whose target
 * is unknown. An unexpected failure is logged server-side instead, so a
 * systematically failing lookup is diagnosable rather than silent.
 *
 * The row lookup, the existence check, and the log sink are injectable so the
 * error path is testable without corrupting a real database.
 *
 * @param {unknown} documentId
 * @param {{ getFileRecord?: Function, fileExists?: Function, logFailure?: Function }} [deps]
 * @returns {boolean}
 */
export function isDocumentFileAvailable(
  documentId,
  {
    getFileRecord = getDocumentFileRecord,
    fileExists = existsSync,
    logFailure = (message) => console.error(message),
  } = {}
) {
  if (!Number.isInteger(documentId) || Number(documentId) <= 0) {
    return false;
  }

  try {
    const document = getFileRecord(documentId);

    if (!document) {
      return false;
    }

    const resolvedFile = resolveStoredFilePath(document);

    if (!resolvedFile) {
      return false;
    }

    return Boolean(fileExists(resolvedFile.absoluteFilePath));
  } catch (error) {
    // Numeric id and the error text only -- no title, filename, or resolved
    // path, keeping this consistent with the rest of the log-safe channels.
    logFailure(
      `[document-availability] check failed for document ${documentId}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}

/**
 * Delete a document and everything that depends on it.
 *
 * Most child rows (chunks, symptom/procedure links, tag links) are removed by
 * `ON DELETE CASCADE`; the polymorphic note links are not foreign keys, so they
 * are cleared explicitly here. Returns the cleanup counts the API surfaces.
 *
 * `document` must include `id`, `stored_filename`, and `file_path`.
 */
export async function deleteDocument(document) {
  const documentId = document.id;

  const linkedCounts = db
    .prepare(`
      SELECT
        (SELECT COUNT(*) FROM symptom_documents WHERE document_id = ?) AS symptom_count,
        (SELECT COUNT(*) FROM procedure_documents WHERE document_id = ?) AS procedure_count,
        (SELECT COUNT(*) FROM notes WHERE related_entity_type = 'document' AND related_entity_id = ?) AS note_count
    `)
    .get(documentId, documentId, documentId);

  const resolved = resolveStoredFilePath(document);

  // Move the stored PDF aside before touching the database so the row delete and
  // file removal are all-or-nothing: if the DB work fails we restore the file,
  // and we only remove it for good once the row is committed gone.
  let movedAside = null;
  if (resolved) {
    const trashPath = `${resolved.absoluteFilePath}.trash-${documentId}-${process.pid}`;

    try {
      await fs.rename(resolved.absoluteFilePath, trashPath);
      movedAside = trashPath;
    } catch (error) {
      // Nothing to move if the file is already gone; rethrow anything else.
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
  }

  try {
    // withTransaction, not a hand-rolled BEGIN/ROLLBACK: when the write lock
    // cannot be taken (another process holds it past the busy timeout), no
    // transaction was opened, and an unconditional ROLLBACK threw "no
    // transaction is active" -- hiding the real error and skipping the file
    // restore below, so the row outlived its PDF.
    withTransaction(() => {
      db.prepare(`
        UPDATE notes
        SET related_entity_type = 'none',
            related_entity_id = NULL,
            document_id = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE related_entity_type = 'document' AND related_entity_id = ?
      `).run(documentId);

      // A delete is a library event, like archive and restore: it moves the
      // library generation in the same transaction, so a request that was
      // shown this document can tell it is gone (documentArchiveService.js).
      logDocumentDeletion(db, documentId);
      db.prepare("DELETE FROM documents WHERE id = ?").run(documentId);
      pruneOrphanTags();
    });
  } catch (error) {
    // Restore the file we moved aside so the row and its PDF stay consistent.
    if (movedAside) {
      await fs.rename(movedAside, resolved.absoluteFilePath);
    }

    throw error;
  }

  if (movedAside) {
    await fs.rm(movedAside, { force: true });
  }

  // The in-memory embedding cache still holds this document's chunks; drop it so
  // deleted PDF text can no longer be retrieved, cited, or sent to OpenAI.
  clearChunkEmbeddingCache();

  return {
    symptomLinksRemoved: linkedCounts.symptom_count,
    procedureLinksRemoved: linkedCounts.procedure_count,
    noteLinksCleared: linkedCounts.note_count,
    fileRemoved: Boolean(resolved),
  };
}

function mapDocumentRow(row, tags = []) {
  return {
    id: row.id,
    title: row.title,
    originalFilename: row.original_filename,
    storedFilename: row.stored_filename,
    filePath: row.file_path,
    fileType: row.file_type,
    system: row.system,
    subsystem: row.subsystem || "",
    documentType: row.document_type,
    source: row.source || "",
    notes: row.notes || "",
    extractionStatus: row.extraction_status,
    pageCount: row.page_count,
    isFavorite: Boolean(row.is_favorite),
    isBookmarked: Boolean(row.is_bookmarked),
    tags,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    vehicleLabel: `${row.year} ${row.make} ${row.model} ${row.trim}`,
    // Soft archive: null for every active document. An archived one is still
    // readable by id (history, provenance, its PDF) but is never evidence.
    archivedAt: row.archived_at ?? null,
    archivedReason: row.archived_reason ?? null,
    archiveBatch: row.archive_batch ?? null,
  };
}

function attachTags(rows, mapRow) {
  const tagsByDocument = getTagsForDocuments(rows.map((row) => row.id));
  return rows.map((row) => mapRow(row, tagsByDocument.get(row.id) || []));
}

function getDocumentBaseQuery() {
  return `
    SELECT
      documents.id,
      documents.title,
      documents.original_filename,
      documents.stored_filename,
      documents.file_path,
      documents.file_type,
      documents.system,
      documents.subsystem,
      documents.document_type,
      documents.source,
      documents.notes,
      documents.extraction_status,
      documents.page_count,
      documents.is_favorite,
      documents.is_bookmarked,
      documents.created_at,
      documents.updated_at,
      documents.archived_at,
      documents.archived_reason,
      documents.archive_batch,
      vehicles.year,
      vehicles.make,
      vehicles.model,
      vehicles.trim
    FROM documents
    JOIN vehicles ON vehicles.id = documents.vehicle_id
  `;
}

// The filters the Documents page can apply. One builder feeds both the page
// query and its COUNT(*), so the reported total can never disagree with the rows
// a page actually returns. Every value is bound as a parameter, never spliced.
//
// Semantics match what the page used to do in the browser: system/type are exact
// matches, the tag is a case-insensitive exact match, and `favorite`/`bookmarked`
// take "true" (only those) or "false" (everything but those). Anything else --
// including "" and "all" -- applies no filter, so a stale link degrades to the
// unfiltered list instead of an error.
function buildDocumentListFilter({
  system = "",
  documentType = "",
  favorite = "",
  bookmarked = "",
  tag = "",
  archived = "",
} = {}) {
  const clauses = [];
  const params = [];

  // The active library by default. `archived=only` lists the archived
  // documents, `archived=all` both; any other value is the default, so a stale
  // link can never widen the list by accident.
  if (archived === "only") {
    clauses.push(`NOT (${ACTIVE_DOCUMENT_SQL})`);
  } else if (archived !== "all") {
    clauses.push(ACTIVE_DOCUMENT_SQL);
  }

  const trimmedSystem = typeof system === "string" ? system.trim() : "";
  const trimmedType = typeof documentType === "string" ? documentType.trim() : "";
  const trimmedTag = typeof tag === "string" ? tag.trim() : "";

  if (trimmedSystem) {
    clauses.push("documents.system = ?");
    params.push(trimmedSystem);
  }

  if (trimmedType) {
    clauses.push("documents.document_type = ?");
    params.push(trimmedType);
  }

  if (favorite === "true") {
    clauses.push("documents.is_favorite = 1");
  } else if (favorite === "false") {
    clauses.push("documents.is_favorite = 0");
  }

  if (bookmarked === "true") {
    clauses.push("documents.is_bookmarked = 1");
  } else if (bookmarked === "false") {
    clauses.push("documents.is_bookmarked = 0");
  }

  if (trimmedTag) {
    clauses.push(`EXISTS (
      SELECT 1
      FROM document_tags
      JOIN tags ON tags.id = document_tags.tag_id
      WHERE document_tags.document_id = documents.id
        AND tags.name = ? COLLATE NOCASE
    )`);
    params.push(trimmedTag);
  }

  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    params,
  };
}

// The library's last-touched time as the Documents page has always ordered it
// (updated, falling back to created). datetime() normalizes the bare
// `YYYY-MM-DD HH:MM:SS` SQLite writes and ISO `...T...Z` text to one comparable
// form, so the two spellings cannot sort apart.
const DOCUMENT_TOUCHED_AT_SQL =
  "datetime(COALESCE(NULLIF(documents.updated_at, ''), documents.created_at))";

// Every ordering ends in `documents.id DESC`, a unique tie-breaker: without it
// rows sharing a leading value could swap places between two page queries and a
// document would appear on two pages or on none. The tie order before the id is
// the library's legacy order (newest created first), which is also what the
// browser's stable sort used to leave behind.
const DOCUMENT_LIST_SORTS = {
  newest: `ORDER BY ${DOCUMENT_TOUCHED_AT_SQL} DESC, documents.created_at DESC, documents.id DESC`,
  oldest: `ORDER BY ${DOCUMENT_TOUCHED_AT_SQL} ASC, documents.created_at DESC, documents.id DESC`,
};

// Title A-Z is ordered the way the Documents page always ordered it in the
// browser: `localeCompare(..., { sensitivity: "base" })`. SQLite cannot do
// that -- NOCASE folds ASCII case and then compares UTF-8 bytes, so a title led
// by a symbol or emoji ("❗️TSB ...") sorted after "Z" and an accented "É" after
// every ASCII letter -- and node:sqlite offers no way to register a collation.
// The locale is pinned so the order does not depend on the server's settings.
const titleCollator = new Intl.Collator("en-US", { sensitivity: "base" });

// Same tie-breakers as the SQL orderings: newest created first, then id. `id`
// is unique, so the order is total and a page boundary can never repeat or
// skip a row.
function compareTitleKeys(first, second) {
  return (
    titleCollator.compare(first.title ?? "", second.title ?? "") ||
    (first.created_at < second.created_at ? 1 : first.created_at > second.created_at ? -1 : 0) ||
    second.id - first.id
  );
}

export const DOCUMENT_LIST_SORT_KEYS = [...Object.keys(DOCUMENT_LIST_SORTS), "title_asc"];

// Title A-Z in two steps, both on the server. Read only the sort key -- id,
// title, created_at -- for every matching document, order those in JS, then
// load full rows for the requested slice alone. The browser still receives one
// page; the server reads three short columns per matching row instead of
// sorting inside SQLite.
function listDocumentRowsByTitle({ whereSql, params, limit, offset }) {
  const keys = db
    .prepare(`
      SELECT documents.id, documents.title, documents.created_at
      FROM documents
      JOIN vehicles ON vehicles.id = documents.vehicle_id
      ${whereSql}
    `)
    .all(...params);

  keys.sort(compareTitleKeys);

  const slice = limit ? keys.slice(offset, offset + limit) : keys;

  if (!slice.length) {
    return [];
  }

  // One bound parameter however long the slice is (the unpaged form can ask
  // for the whole library), rather than one `?` per id.
  const rowsById = new Map(
    db
      .prepare(`
        ${getDocumentBaseQuery()}
        WHERE documents.id IN (SELECT value FROM json_each(?))
      `)
      .all(JSON.stringify(slice.map((key) => key.id)))
      .map((row) => [row.id, row])
  );

  return slice.map((key) => rowsById.get(key.id)).filter(Boolean);
}

// Rows matching `filters`, or the whole library with none. Not a page count:
// the Documents page uses it to know how many pages exist.
export function countDocuments(filters = {}) {
  const { whereSql, params } = buildDocumentListFilter(filters);

  return Number(
    db
      .prepare(`SELECT COUNT(*) AS count FROM documents ${whereSql}`)
      .get(...params).count
  );
}

// Document ids that have at least one chunk not embedded at the current version
// (never embedded, or embedded under an older model/dimension). Used to show an
// "embedding pending" hint: such documents are still findable by keyword, but
// have not yet gained semantic ranking.
function getPendingEmbeddingDocumentIds(documentIds = null) {
  // A page only needs the answer for its own rows. Scanning every chunk in the
  // library to decorate 25 of them is the same whole-library cost this paging
  // exists to remove, so a known id list narrows the query.
  const narrowed = Array.isArray(documentIds);

  if (narrowed && documentIds.length === 0) {
    return new Set();
  }

  const rows = db
    .prepare(`
      SELECT DISTINCT document_id
      FROM document_chunks
      WHERE COALESCE(embedding_version, '') <> ?
      ${narrowed ? `AND document_id IN (${documentIds.map(() => "?").join(", ")})` : ""}
    `)
    .all(config.openAiEmbeddingVersion, ...(narrowed ? documentIds : []));

  return new Set(rows.map((row) => row.document_id));
}

/**
 * List documents.
 *
 * With no options every document is returned, newest created first (backward
 * compatible: the other record pages read the whole list). Pass a positive
 * `limit` (and optional `offset`) to page through a large library, and any of
 * the filters to narrow it. Pass `sort` (`newest`, `oldest`, `title_asc`) for the
 * Documents page's own orderings; an unknown or missing `sort` keeps the legacy
 * order.
 */
export function listDocuments({
  limit = null,
  offset = 0,
  sort = "",
  ...filters
} = {}) {
  const hasLimit = Number.isInteger(limit) && limit > 0;
  const safeOffset = Number.isInteger(offset) && offset > 0 ? offset : 0;
  const { whereSql, params } = buildDocumentListFilter(filters);
  const orderSql =
    DOCUMENT_LIST_SORTS[sort] ||
    "ORDER BY documents.created_at DESC, documents.id DESC";

  const rows =
    sort === "title_asc"
      ? listDocumentRowsByTitle({
          whereSql,
          params,
          limit: hasLimit ? limit : null,
          offset: safeOffset,
        })
      : db
          .prepare(`
            ${getDocumentBaseQuery()}
            ${whereSql}
            ${orderSql}
            ${hasLimit ? "LIMIT ? OFFSET ?" : ""}
          `)
          .all(...params, ...(hasLimit ? [limit, safeOffset] : []));

  const documents = attachTags(rows, (row, tags) => mapDocumentRow(row, tags));
  const pendingIds = getPendingEmbeddingDocumentIds(
    hasLimit ? documents.map((document) => document.id) : null
  );

  return documents.map((document) => ({
    ...document,
    embeddingPending: pendingIds.has(document.id),
  }));
}

export function getDocumentFilterOptions() {
  const systems = db
    .prepare(`
      SELECT DISTINCT system
      FROM documents
      WHERE system IS NOT NULL AND TRIM(system) <> ''
      ORDER BY system COLLATE NOCASE ASC
    `)
    .all()
    .map((row) => row.system);

  const documentTypes = db
    .prepare(`
      SELECT DISTINCT document_type
      FROM documents
      WHERE document_type IS NOT NULL AND TRIM(document_type) <> ''
      ORDER BY document_type COLLATE NOCASE ASC
    `)
    .all()
    .map((row) => row.document_type);

  return {
    systems,
    documentTypes,
    tags: listAllTags(),
  };
}

function buildSnippet(text, query) {
  const cleanText = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";

  if (!cleanText) {
    return "";
  }

  if (!query) {
    return cleanText.length > 180 ? `${cleanText.slice(0, 177)}...` : cleanText;
  }

  const loweredText = cleanText.toLowerCase();
  const loweredQuery = query.toLowerCase();
  const matchIndex = loweredText.indexOf(loweredQuery);

  if (matchIndex === -1) {
    return cleanText.length > 180 ? `${cleanText.slice(0, 177)}...` : cleanText;
  }

  const snippetRadius = 80;
  const start = Math.max(0, matchIndex - snippetRadius);
  const end = Math.min(cleanText.length, matchIndex + loweredQuery.length + snippetRadius);
  const snippet = cleanText.slice(start, end).trim();
  const prefix = start > 0 ? "..." : "";
  const suffix = end < cleanText.length ? "..." : "";

  return `${prefix}${snippet}${suffix}`;
}

function buildMatchSnippet(row, query) {
  const fieldsInPriorityOrder = [
    { label: "Title", value: row.title || "" },
    { label: "Filename", value: row.original_filename || "" },
    { label: "Notes", value: row.notes || "" },
    { label: "Extracted text", value: row.extracted_text || "" },
  ];

  if (!query) {
    const previewField =
      fieldsInPriorityOrder.find(
        (field) => field.label === "Notes" && field.value.trim()
      ) ||
      fieldsInPriorityOrder.find(
        (field) => field.label === "Extracted text" && field.value.trim()
      ) ||
      fieldsInPriorityOrder.find(
        (field) => field.label === "Filename" && field.value.trim()
      ) ||
      fieldsInPriorityOrder.find((field) => field.value.trim());

    return {
      snippet: previewField ? buildSnippet(previewField.value, "") : "",
      snippetField: previewField ? previewField.label : "",
    };
  }

  const loweredQuery = query.toLowerCase();
  const matchingField = fieldsInPriorityOrder.find((field) =>
    field.value.toLowerCase().includes(loweredQuery)
  );

  if (!matchingField) {
    return {
      snippet: "",
      snippetField: "",
    };
  }

  return {
    snippet: buildSnippet(matchingField.value, query),
    snippetField: matchingField.label,
  };
}

function mapSearchResultRow(row, query, tags) {
  const baseDocument = mapDocumentRow(row, tags);
  const matchSnippet = buildMatchSnippet(row, query);

  return {
    ...baseDocument,
    relevanceScore: row.relevance_score,
    snippet: matchSnippet.snippet,
    snippetField: matchSnippet.snippetField,
  };
}

// Document search is paged so a large library can never be pulled in one
// response. The default is what the Search page requests; the maximum is the
// ceiling the service enforces no matter what a caller asks for.
export const DOCUMENT_SEARCH_PAGE_SIZE = 25;
export const DOCUMENT_SEARCH_MAX_PAGE_SIZE = 100;

/**
 * Search documents, one bounded page at a time.
 *
 * Returns `{ results, total, limit, offset, hasMore }`, where `total` is the
 * full count of matching documents (from a separate `COUNT(*)` that reuses the
 * exact same WHERE clause and bound filter parameters) and `results` holds at
 * most `limit` rows. `limit`/`offset` are clamped here as well as in the route,
 * so no caller can obtain the whole library.
 */
export function searchDocuments({
  query = "",
  system = "",
  documentType = "",
  favorite = "",
  bookmarked = "",
  tag = "",
  sort = "relevance",
  limit = DOCUMENT_SEARCH_PAGE_SIZE,
  offset = 0,
}) {
  const safeLimit = Math.min(
    Number.isSafeInteger(limit) && limit > 0 ? limit : DOCUMENT_SEARCH_PAGE_SIZE,
    DOCUMENT_SEARCH_MAX_PAGE_SIZE
  );
  const safeOffset = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;

  const trimmedQuery = query.trim();
  const loweredQuery = trimmedQuery.toLowerCase();
  const searchPattern = `%${loweredQuery}%`;
  // Keyword search and every record picker search the active library only: an
  // archived document can be read by id but never newly linked or cited.
  const whereClauses = [ACTIVE_DOCUMENT_SQL];
  // Relevance params bind into the SELECT list, filter params into the WHERE
  // clause. They are kept apart so the COUNT(*) query can bind exactly the
  // filter params and nothing else — that is what keeps the reported total from
  // disagreeing with the rows actually returned.
  const relevanceParams = [];
  const filterParams = [];

  const relevanceSql = trimmedQuery
    ? `
      (
        CASE
          WHEN lower(documents.title) = ? THEN 900
          WHEN lower(documents.title) LIKE ? THEN 400
          ELSE 0
        END
        + CASE
          WHEN lower(documents.original_filename) = ? THEN 700
          WHEN lower(documents.original_filename) LIKE ? THEN 300
          ELSE 0
        END
        + CASE
          WHEN lower(COALESCE(documents.notes, '')) LIKE ? THEN 200
          ELSE 0
        END
        + CASE
          WHEN lower(COALESCE(documents.extracted_text, '')) LIKE ? THEN 100
          ELSE 0
        END
        + CASE
          WHEN EXISTS (
            SELECT 1
            FROM document_tags
            JOIN tags ON tags.id = document_tags.tag_id
            WHERE document_tags.document_id = documents.id
              AND lower(tags.name) LIKE ?
          ) THEN 250
          ELSE 0
        END
      )
    `
    : "0";

  if (trimmedQuery) {
    relevanceParams.push(
      loweredQuery,
      searchPattern,
      loweredQuery,
      searchPattern,
      searchPattern,
      searchPattern,
      searchPattern
    );

    whereClauses.push(`(
      lower(documents.title) LIKE ?
      OR lower(documents.original_filename) LIKE ?
      OR lower(COALESCE(documents.notes, '')) LIKE ?
      OR lower(COALESCE(documents.extracted_text, '')) LIKE ?
      OR EXISTS (
        SELECT 1
        FROM document_tags
        JOIN tags ON tags.id = document_tags.tag_id
        WHERE document_tags.document_id = documents.id
          AND lower(tags.name) LIKE ?
      )
    )`);

    filterParams.push(
      searchPattern,
      searchPattern,
      searchPattern,
      searchPattern,
      searchPattern
    );
  }

  if (system) {
    whereClauses.push("documents.system = ?");
    filterParams.push(system);
  }

  if (documentType) {
    whereClauses.push("documents.document_type = ?");
    filterParams.push(documentType);
  }

  if (favorite === "true") {
    whereClauses.push("documents.is_favorite = 1");
  }

  if (bookmarked === "true") {
    whereClauses.push("documents.is_bookmarked = 1");
  }

  const trimmedTag = typeof tag === "string" ? tag.trim() : "";

  if (trimmedTag) {
    whereClauses.push(`EXISTS (
      SELECT 1
      FROM document_tags
      JOIN tags ON tags.id = document_tags.tag_id
      WHERE document_tags.document_id = documents.id
        AND tags.name = ? COLLATE NOCASE
    )`);
    filterParams.push(trimmedTag);
  }

  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";

  // Every ordering ends in `documents.id DESC`. Without that unique tie-breaker
  // rows sharing the leading sort value could be ordered differently between two
  // page queries, so a document could appear on two pages or on none.
  const sortSql = {
    relevance: trimmedQuery
      ? "ORDER BY relevance_score DESC, documents.created_at DESC, documents.id DESC"
      : "ORDER BY documents.created_at DESC, documents.id DESC",
    newest: "ORDER BY documents.created_at DESC, documents.id DESC",
    title:
      "ORDER BY documents.title COLLATE NOCASE ASC, documents.created_at DESC, documents.id DESC",
  }[sort] || "ORDER BY documents.created_at DESC, documents.id DESC";

  const total = Number(
    db
      .prepare(`
        SELECT COUNT(*) AS count
        FROM documents
        JOIN vehicles ON vehicles.id = documents.vehicle_id
        ${whereSql}
      `)
      .get(...filterParams).count
  );

  const rows = db
    .prepare(`
      SELECT
        documents.id,
        documents.title,
        documents.original_filename,
        documents.stored_filename,
        documents.file_path,
        documents.file_type,
        documents.system,
        documents.subsystem,
        documents.document_type,
        documents.source,
        documents.notes,
        documents.extracted_text,
        documents.extraction_status,
        documents.page_count,
        documents.is_favorite,
        documents.is_bookmarked,
        documents.created_at,
        documents.updated_at,
        vehicles.year,
        vehicles.make,
        vehicles.model,
        vehicles.trim,
        ${relevanceSql} AS relevance_score
      FROM documents
      JOIN vehicles ON vehicles.id = documents.vehicle_id
      ${whereSql}
      ${sortSql}
      LIMIT ? OFFSET ?
    `)
    .all(...relevanceParams, ...filterParams, safeLimit, safeOffset);

  const results = attachTags(rows, (row, tags) =>
    mapSearchResultRow(row, trimmedQuery, tags)
  );

  return {
    results,
    total,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + results.length < total,
  };
}

// True when the document has at least one chunk not embedded at the current
// version. Targeted single-document form of getPendingEmbeddingDocumentIds, so
// getDocument does not have to scan every chunk in the library.
function documentHasPendingEmbedding(documentId) {
  const row = db
    .prepare(`
      SELECT 1
      FROM document_chunks
      WHERE document_id = ?
        AND COALESCE(embedding_version, '') <> ?
      LIMIT 1
    `)
    .get(documentId, config.openAiEmbeddingVersion);

  return Boolean(row);
}

// A single mapped document, or undefined when it does not exist. Uses a direct
// `WHERE id = ?` lookup (not a whole-library scan) but returns the same shape as
// the list view: tags attached and the embedding-pending flag set.
export function getDocument(documentId) {
  const row = db
    .prepare(`${getDocumentBaseQuery()} WHERE documents.id = ?`)
    .get(documentId);

  if (!row) {
    return undefined;
  }

  const [document] = attachTags([row], (tagRow, tags) => mapDocumentRow(tagRow, tags));

  return {
    ...document,
    embeddingPending: documentHasPendingEmbedding(documentId),
  };
}

// Minimal row for serving a document's stored file (download/inline view).
export function getDocumentFileRecord(documentId) {
  return db
    .prepare(`
      SELECT
        id,
        original_filename,
        stored_filename,
        file_path,
        file_type
      FROM documents
      WHERE id = ?
    `)
    .get(documentId);
}

// Minimal row for locating a document's stored file on disk, used by the
// re-extract and delete flows. Returns undefined when the document is missing.
export function getDocumentFileLocation(documentId) {
  return db
    .prepare(`
      SELECT id, stored_filename, file_path
      FROM documents
      WHERE id = ?
    `)
    .get(documentId);
}

// Raw metadata row (snake_case) for the partial-update merge in the route.
// Returns undefined when the document does not exist.
export function getDocumentMetadataRecord(documentId) {
  return db
    .prepare(`
      SELECT
        id,
        title,
        system,
        subsystem,
        document_type,
        source,
        notes,
        is_favorite,
        is_bookmarked
      FROM documents
      WHERE id = ?
    `)
    .get(documentId);
}

// SQLITE_CONSTRAINT_UNIQUE, as node:sqlite reports it on `error.errcode`.
const SQLITE_CONSTRAINT_UNIQUE = 2067;

/**
 * Archive or restore one document from the app (the route). Returns that
 * document's change row (`archive` / `already_archived` / `restore` /
 * `not_archived`). The embedding cache needs no explicit clear: it is keyed on
 * the library generation, which this change moves.
 *
 * @param {number} documentId
 * @param {"archive" | "restore"} action
 * @param {string} [reason]
 */
export function changeDocumentArchiveState(documentId, action, reason = "") {
  const result = applyArchiveChange(db, {
    action,
    documentIds: [documentId],
    reason,
    source: "api",
    withTransaction,
  });

  return result.rows[0];
}

/**
 * An upload whose exact bytes are already a document (audit 1B-03). Carries the
 * existing document's id and title so the route can name it in its 409.
 */
export class DuplicateDocumentError extends Error {
  /** @param {{ id: number, title: string, archived_at?: string | null }} existingDocument */
  constructor(existingDocument) {
    const archived = Boolean(existingDocument.archived_at);
    // An archived document keeps its file_md5, so the same bytes can never come
    // back as a second, active copy. Say so, and point at restore instead.
    super(
      archived
        ? `This PDF is already in the library as "${existingDocument.title}", which is archived. Restore that document instead of uploading it again.`
        : `This PDF is already uploaded as "${existingDocument.title}".`
    );
    this.name = "DuplicateDocumentError";
    this.existingDocument = { id: existingDocument.id, title: existingDocument.title, archived };
  }
}

/**
 * Older documents with no stored fingerprint whose PDF has these bytes.
 *
 * Migration 007 could record `file_md5` (unique) on only ONE of two older
 * uploads with identical bytes; the other kept NULL. Once the one holding the
 * fingerprint is deleted, a lookup by `file_md5` alone no longer sees the
 * other, archived or not (Codex review of PR #211, finding 4). These rows are
 * few (7 in the owner's library) and their number only shrinks, since every
 * new document records its fingerprint. Their files are compared by size
 * first, so a file is read only when its size matches. Nothing is written: an
 * archived row stays byte-identical. A missing or unreadable file is skipped.
 *
 * @param {string} fileMd5
 * @param {number | undefined} byteLength
 * @returns {Array<{ id: number, title: string, archived_at: string | null }>}
 */
function findUnfingerprintedDocumentsWithBytes(fileMd5, byteLength) {
  const rows = db
    .prepare(
      "SELECT id, title, archived_at, stored_filename, file_path FROM documents WHERE file_md5 IS NULL OR TRIM(file_md5) = '' ORDER BY id"
    )
    .all();
  const matches = [];

  for (const row of rows) {
    // Basename only, as everywhere else, so a stored value cannot reach outside
    // the uploads folder.
    const fileName = path.basename(String(row.stored_filename || row.file_path || ""));

    if (!fileName) {
      continue;
    }

    const filePath = path.join(config.uploadsDir, fileName);

    try {
      if (Number.isInteger(byteLength) && statSync(filePath).size !== byteLength) {
        continue;
      }

      if (md5Hex(readFileSync(filePath)) === fileMd5) {
        matches.push({
          id: Number(row.id),
          title: String(row.title),
          archived_at: typeof row.archived_at === "string" ? row.archived_at : null,
        });
      }
    } catch {
      // A legacy row whose file is gone cannot hold these bytes.
    }
  }

  return matches;
}

/**
 * The document that already holds these exact bytes (active or archived), or
 * undefined. Looks at `file_md5` first; when nothing active holds it there, it
 * also checks the older documents that have no fingerprint (see above). An
 * active match is preferred, so the 409 says "already uploaded" rather than
 * "restore it" when an active copy exists.
 *
 * @param {string} fileMd5
 * @param {number} [byteLength] the file's size, to skip reading files that cannot match
 * @returns {{ id: number, title: string, archived_at: string | null } | undefined}
 */
export function findDocumentByFileMd5(fileMd5, byteLength) {
  const byFingerprint = /** @type {{ id: number, title: string, archived_at: string | null } | undefined} */ (
    db.prepare("SELECT id, title, archived_at FROM documents WHERE file_md5 = ? LIMIT 1").get(fileMd5)
  );

  if (byFingerprint && !byFingerprint.archived_at) {
    return byFingerprint;
  }

  const unfingerprinted = findUnfingerprintedDocumentsWithBytes(fileMd5, byteLength);
  return unfingerprinted.find((document) => !document.archived_at) || byFingerprint || unfingerprinted[0];
}

// Persist an uploaded PDF: derive its stored path, write the file, extract its
// text/pages, insert the row, rebuild chunks, and set tags — returning the
// freshly mapped document. On any failure the written file and (if it was
// created) the row + chunks are cleaned up before the error is rethrown, so a
// failed upload never leaves an orphan file or half-inserted document. Fields
// are already parsed/normalized by the caller.
//
// The same bytes are never stored twice (audit 1B-03): the row records
// `file_md5`, a file already present throws DuplicateDocumentError before
// anything is written, and the unique index on `file_md5` turns a simultaneous
// second upload into the same error rather than a second copy.
export async function createDocument({
  fileBuffer,
  originalFilename,
  mimetype,
  titleInput,
  system,
  subsystem,
  documentType,
  source,
  notes,
  isBookmarked,
  tags,
  hasTags,
}) {
  const storedFilename = createStoredFilename(originalFilename);
  const absoluteFilePath = path.join(config.uploadsDir, storedFilename);
  const relativeFilePath = `server/uploads/${storedFilename}`.replace(/\\/g, "/");
  const fileType =
    path.extname(originalFilename).toLowerCase() === ".pdf"
      ? "application/pdf"
      : mimetype || "application/octet-stream";
  const title = titleInput || deriveTitleFromFilename(originalFilename);
  const fileMd5 = md5Hex(fileBuffer);
  const existingDocument = findDocumentByFileMd5(fileMd5, fileBuffer.length);

  if (existingDocument) {
    throw new DuplicateDocumentError(existingDocument);
  }

  let createdDocumentId = null;

  try {
    await fs.writeFile(absoluteFilePath, fileBuffer);

    const extractionResult = await extractPdfData(fileBuffer);
    const vehicleId = getVehicleId();

    // The row and its chunks commit together, so a failed rebuild can never
    // leave a document row with no chunks behind it (audit 1B-04).
    const newDocumentId = withTransaction(() => {
      const result = db
        .prepare(`
          INSERT INTO documents (
            vehicle_id,
            title,
            original_filename,
            stored_filename,
            file_path,
            file_type,
            system,
            subsystem,
            document_type,
            source,
            file_md5,
            extracted_text,
            extraction_status,
            page_count,
            notes,
            is_favorite,
            is_bookmarked
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          vehicleId,
          title,
          originalFilename,
          storedFilename,
          relativeFilePath,
          fileType,
          system,
          subsystem,
          documentType,
          source,
          fileMd5,
          extractionResult.extractedText,
          extractionResult.extractionStatus,
          extractionResult.pageCount,
          notes,
          0,
          isBookmarked ? 1 : 0
        );
      const insertedId = Number(result.lastInsertRowid);

      rebuildDocumentChunksFromPages(insertedId, extractionResult.pages);
      return insertedId;
    });
    createdDocumentId = newDocumentId;

    if (hasTags) {
      setDocumentTags(newDocumentId, tags);
    }

    return getDocument(newDocumentId);
  } catch (error) {
    await fs.rm(absoluteFilePath, { force: true });

    if (createdDocumentId) {
      try {
        db.prepare("DELETE FROM document_chunks WHERE document_id = ?").run(createdDocumentId);
        db.prepare("DELETE FROM documents WHERE id = ?").run(createdDocumentId);
      } catch {
        // Best-effort cleanup; surface the original create error to the caller.
      }
    }

    // Another upload of the same bytes committed while this one was extracting.
    const racedDocument =
      error?.errcode === SQLITE_CONSTRAINT_UNIQUE ? findDocumentByFileMd5(fileMd5, fileBuffer.length) : undefined;

    if (racedDocument) {
      throw new DuplicateDocumentError(racedDocument);
    }

    throw error;
  }
}

// Re-run extraction for an existing document from its stored bytes: refresh the
// extracted text/status/page count and rebuild its chunks, returning the freshly
// mapped document.
/**
 * Write an already-computed extraction result over a document: text, status,
 * page count, then its chunks.
 *
 * Split out of `reextractDocument` so a caller that must inspect an extraction
 * before trusting it (the N0 recovery batch checks OCR actually produced
 * substantive text) can run the same persistence the upload route runs, instead
 * of extracting twice or hand-rolling a second copy of these writes.
 *
 * The row update and the chunk rebuild are ONE transaction (audit 1B-04). They
 * used to be two, and a failure in the rebuild left the row holding the new
 * text over the old chunks -- a document whose Ask results no longer matched
 * what it claimed to contain. Now a failure anywhere leaves the document exactly
 * as it was: old text, old status, old chunks.
 */
export function persistExtractionResult(documentId, extractionResult) {
  return withTransaction(() => {
    db.prepare(`
      UPDATE documents
      SET
        extracted_text = ?,
        extraction_status = ?,
        page_count = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      extractionResult.extractedText,
      extractionResult.extractionStatus,
      extractionResult.pageCount,
      documentId
    );

    return rebuildDocumentChunksFromPages(documentId, extractionResult.pages);
  });
}

export async function reextractDocument(documentId, fileBuffer) {
  const extractionResult = await extractPdfData(fileBuffer);

  persistExtractionResult(documentId, extractionResult);

  return getDocument(documentId);
}

// Update an existing document's editable metadata (fields already merged +
// normalized by the caller). Tag replacement is a separate, caller-driven step.
export function updateDocumentMetadata(documentId, fields) {
  db.prepare(`
    UPDATE documents
    SET
      title = ?,
      system = ?,
      subsystem = ?,
      document_type = ?,
      source = ?,
      notes = ?,
      is_favorite = ?,
      is_bookmarked = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    fields.title,
    fields.system,
    fields.subsystem,
    fields.documentType,
    fields.source,
    fields.notes,
    fields.isFavorite ? 1 : 0,
    fields.isBookmarked ? 1 : 0,
    documentId
  );

  // The cache carries per-chunk document title/system copied at load time; drop
  // it so retrieval citations reflect the updated metadata instead of stale values.
  clearChunkEmbeddingCache();
}
