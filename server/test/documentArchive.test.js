import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";

// Soft archive (library cleanup). An archived document leaves every path that
// SELECTS evidence -- keyword retrieval, the embedding (vector) cache, hybrid
// retrieval, and therefore Ask, the planner, and procedure suggestions -- while
// its row, chunks, embeddings, links, and stored PDF stay exactly as they were,
// so restore is exact. These tests are written against the service directly;
// documentArchiveRoutes.test.js covers the HTTP side and documentArchiveCli the
// command.

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-"));
process.env.DATABASE_FILE = path.join(tempRoot, "archive.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "test-key";

const { config } = await import("../src/config.js");
const { db, withTransaction } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { float32ArrayToBuffer, loadChunkEmbeddingCache } = await import("../src/services/chunkEmbeddingService.js");
const { retrieveRelevantChunks, retrieveKeywordChunks } = await import("../src/services/chunkRetrievalService.js");
const { rebuildDocumentChunksFromPages } = await import("../src/services/documentChunkService.js");
const { getDocument, listDocuments, countDocuments, searchDocuments, deleteDocument } = await import("../src/services/documentService.js");
const { askQuestionUsingDocuments } = await import("../src/services/aiAnswerService.js");
const { searchRepairDocs } = await import("../src/services/agent/repairTools.js");
const archive = await import("../src/services/documentArchiveService.js");

initializeDatabase();

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const vehicleId = db.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
let counter = 0;

function makeVector(index) {
  const vector = new Float32Array(config.openAiEmbeddingDimensions);
  vector[index] = 1;
  return vector;
}

/** A document with one embedded chunk whose text carries `word`. */
function seedDocument(word, { vectorIndex = 0 } = {}) {
  counter += 1;
  const id = Number(
    db
      .prepare(
        `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, file_path, system, document_type, extraction_status, file_md5)
         VALUES (?, ?, ?, ?, ?, 'Brakes', 'Repair Manual', 'completed', ?)`
      )
      .run(vehicleId, `${word} manual`, `${word}.pdf`, `${word}-stored.pdf`, `server/uploads/${word}-stored.pdf`, `md5-${word}-${counter}`)
      .lastInsertRowid
  );
  rebuildDocumentChunksFromPages(id, [{ pageNumber: 1, text: `${word} caliper bolt torque 107 N*m for the front brake.` }]);
  db.prepare("UPDATE document_chunks SET embedding = ?, embedding_version = ? WHERE document_id = ?").run(
    float32ArrayToBuffer(makeVector(vectorIndex)),
    config.openAiEmbeddingVersion,
    id
  );
  return id;
}

/** Every byte the archive must leave alone: the row (minus archive fields) and all chunk columns. */
function documentFingerprint(id) {
  const row = { ...db.prepare("SELECT * FROM documents WHERE id = ?").get(id) };
  delete row.archived_at;
  delete row.archived_reason;
  delete row.archive_batch;
  const hash = createHash("sha256").update(JSON.stringify(row));
  for (const chunk of db.prepare("SELECT * FROM document_chunks WHERE document_id = ? ORDER BY id").all(id)) {
    for (const [key, value] of Object.entries(chunk)) {
      hash.update(key);
      hash.update(value instanceof Uint8Array ? Buffer.from(value) : JSON.stringify(value ?? null));
    }
  }
  return hash.digest("hex");
}

const fakeEmbedding = (index) => async () => makeVector(index);
const docIdsOf = (chunks) => new Set(chunks.map((chunk) => chunk.documentId));
const archiveOne = (id, extra = {}) =>
  archive.applyArchiveChange(db, { action: "archive", documentIds: [id], reason: "test: other plant", source: "test", withTransaction, ...extra });
const restoreOne = (id) => archive.applyArchiveChange(db, { action: "restore", documentIds: [id], source: "test", withTransaction });

test("migration 009 adds nullable archive columns and an audit log, leaving every document active", () => {
  const columns = new Map(db.prepare("PRAGMA table_info(documents)").all().map((column) => [column.name, column]));
  for (const name of ["archived_at", "archived_reason", "archive_batch"]) {
    assert.ok(columns.has(name), `documents.${name} must exist`);
    assert.equal(columns.get(name).notnull, 0);
    assert.equal(columns.get(name).dflt_value, null);
  }
  const logColumns = db.prepare("PRAGMA table_info(document_archive_log)").all().map((column) => column.name);
  for (const name of ["document_id", "action", "batch", "reason", "source", "chunk_count", "chunk_digest", "file_md5", "created_at"]) {
    assert.ok(logColumns.includes(name), `document_archive_log.${name} must exist`);
  }
  // The log must outlive a later permanent delete, so it has no foreign key.
  assert.deepEqual(db.prepare("PRAGMA foreign_key_list(document_archive_log)").all(), []);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM schema_migrations WHERE name = '009_document_archive'").get().c, 1);
});

test("archiving keeps the row, chunks, embeddings and links byte-identical and records an audit entry", () => {
  const id = seedDocument("keepbytes");
  db.prepare("INSERT INTO symptoms (vehicle_id, title) VALUES (?, 'Squeal')").run(vehicleId);
  const symptomId = db.prepare("SELECT MAX(id) id FROM symptoms").get().id;
  db.prepare("INSERT INTO symptom_documents (symptom_id, document_id) VALUES (?, ?)").run(symptomId, id);
  const before = documentFingerprint(id);

  const result = archiveOne(id, { batch: "t1-plant" });

  assert.equal(result.applied, true);
  assert.deepEqual(result.rows.map((row) => [row.documentId, row.status]), [[id, "archive"]]);
  assert.equal(documentFingerprint(id), before, "archive must not touch anything but the archive columns");
  const row = db.prepare("SELECT archived_at, archived_reason, archive_batch FROM documents WHERE id = ?").get(id);
  assert.ok(row.archived_at);
  assert.equal(row.archived_reason, "test: other plant");
  assert.equal(row.archive_batch, "t1-plant");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM symptom_documents WHERE document_id = ?").get(id).c, 1, "links stay");

  const log = archive.listArchiveLog(db, { documentId: id });
  assert.equal(log.length, 1);
  assert.equal(log[0].action, "archive");
  assert.equal(log[0].source, "test");
  assert.equal(log[0].chunkCount, 1);
  assert.match(log[0].chunkDigest, /^[0-9a-f]{64}$/);
});

test("keyword retrieval never returns an archived document, and restore brings it back", async () => {
  const archived = seedDocument("zebraquartz");
  const active = seedDocument("zebraquartz2");

  assert.ok(docIdsOf(retrieveKeywordChunks("zebraquartz caliper")).has(archived));
  archiveOne(archived);

  assert.ok(!docIdsOf(retrieveKeywordChunks("zebraquartz caliper")).has(archived));
  assert.ok(!docIdsOf(await retrieveRelevantChunks("zebraquartz caliper", { mode: "keyword" })).has(archived));
  assert.ok(docIdsOf(retrieveKeywordChunks("zebraquartz2 caliper")).has(active));

  restoreOne(archived);
  assert.ok(docIdsOf(retrieveKeywordChunks("zebraquartz caliper")).has(archived));
});

test("vector and hybrid retrieval exclude an archived document even when its embedding is the closest match", async () => {
  const archived = seedDocument("vectorarchived", { vectorIndex: 7 });
  const question = "front caliper bolt torque";
  const options = { createQueryEmbedding: fakeEmbedding(7), maxChunksPerSource: 0, limit: 20 };

  // Warm the cache first: the cache must not keep serving the archived chunk.
  assert.ok(docIdsOf(await retrieveRelevantChunks(question, options)).has(archived));
  assert.ok(loadChunkEmbeddingCache().some((row) => row.documentId === archived));

  archiveOne(archived);
  assert.ok(!loadChunkEmbeddingCache().some((row) => row.documentId === archived), "embedding cache drops it");
  assert.ok(!docIdsOf(await retrieveRelevantChunks(question, options)).has(archived), "hybrid drops it");

  restoreOne(archived);
  assert.ok(docIdsOf(await retrieveRelevantChunks(question, options)).has(archived), "restore is visible at once");
});

test("an archive written by ANOTHER connection (the CLI while the app runs) invalidates this process's warm cache", async () => {
  const archived = seedDocument("crossprocess", { vectorIndex: 11 });
  const options = { createQueryEmbedding: fakeEmbedding(11), maxChunksPerSource: 0, limit: 20 };
  assert.ok(docIdsOf(await retrieveRelevantChunks("caliper bolt", options)).has(archived));

  const other = new DatabaseSync(config.databaseFile);
  other.exec("PRAGMA busy_timeout = 5000;");
  try {
    const otherTransaction = (fn) => {
      other.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        other.exec("COMMIT");
        return result;
      } catch (error) {
        other.exec("ROLLBACK");
        throw error;
      }
    };
    archive.applyArchiveChange(other, { action: "archive", documentIds: [archived], reason: "cli", source: "cli", withTransaction: otherTransaction });
  } finally {
    other.close();
  }

  // No clearChunkEmbeddingCache() call here: the generation stamp must do it.
  assert.ok(!docIdsOf(await retrieveRelevantChunks("caliper bolt", options)).has(archived));
  restoreOne(archived);
});

test("Ask never shows the model an archived passage", async () => {
  const archived = seedDocument("askarchived", { vectorIndex: 13 });
  const active = seedDocument("askactive", { vectorIndex: 14 });
  archiveOne(archived);
  const shown = [];

  await askQuestionUsingDocuments("askarchived askactive caliper bolt torque", {
    isAiConfigured: true,
    retrieveChunks: (question, options) =>
      retrieveRelevantChunks(question, { ...options, createQueryEmbedding: fakeEmbedding(13) }),
    rewriteQuestion: async (question) => question,
    generateEvidenceAnswer: async ({ chunks, sources } = {}) => {
      for (const item of [...(chunks || []), ...(sources || [])]) shown.push(item.documentId ?? item.chunk?.documentId);
      return { answer: "", claims: [], gaps: [], status: "not_found" };
    },
    generateAnswerText: async () => "",
  }).catch(() => {});

  assert.ok(shown.length > 0, "the model was shown passages");
  assert.ok(!shown.includes(archived), "an archived document reached the model");
  assert.ok(shown.includes(active));
});

test("the planner's search tool never registers an archived source", async () => {
  const archived = seedDocument("plannerarchived", { vectorIndex: 17 });
  archiveOne(archived);
  const result = await searchRepairDocs(
    { query: "plannerarchived caliper bolt torque", limit: 8, taskId: 1 },
    { retrieve: (question, options) => retrieveRelevantChunks(question, { ...options, createQueryEmbedding: fakeEmbedding(17) }) }
  );
  assert.ok(!result.citations.some((citation) => citation.documentId === archived));
});

test("lists, counts and keyword search exclude archived documents by default; the archived view lists them", () => {
  const archived = seedDocument("listarchived");
  const activeBefore = countDocuments();
  archiveOne(archived);

  assert.equal(countDocuments(), activeBefore - 1);
  assert.ok(!listDocuments().some((document) => document.id === archived));
  assert.ok(listDocuments({ archived: "only" }).some((document) => document.id === archived));
  assert.ok(listDocuments({ archived: "all" }).some((document) => document.id === archived));
  assert.ok(!listDocuments({ archived: "only" }).some((document) => document.archivedAt === null));
  assert.equal(searchDocuments({ query: "listarchived" }).total, 0, "pickers and keyword search skip it");
  restoreOne(archived);
  assert.equal(searchDocuments({ query: "listarchived" }).total, 1);
});

test("historical access: the archived document is still readable by id, with its archive state", () => {
  const id = seedDocument("historical");
  archiveOne(id);
  const document = getDocument(id);
  assert.equal(document.id, id);
  assert.ok(document.archivedAt);
  assert.equal(document.archivedReason, "test: other plant");
  restoreOne(id);
  assert.equal(getDocument(id).archivedAt, null);
});

test("dry run plans without writing, and reports already-archived and missing ids", () => {
  const id = seedDocument("dryrun");
  const logBefore = archive.listArchiveLog(db).length;
  const plan = archive.planArchiveChange(db, { action: "archive", documentIds: [id, 999999], reason: "preview" });

  assert.equal(plan.applied, false);
  assert.deepEqual(plan.rows.map((row) => row.status), ["archive", "missing"]);
  assert.equal(db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(id).archived_at, null);
  assert.equal(archive.listArchiveLog(db).length, logBefore);
});

test("a batch with a missing id is refused whole, before anything is written", () => {
  const id = seedDocument("missingbatch");
  assert.throws(
    () => archive.applyArchiveChange(db, { action: "archive", documentIds: [id, 999998], reason: "x", source: "test", withTransaction }),
    /999998/
  );
  assert.equal(db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(id).archived_at, null);
});

test("a failure inside a batch rolls back every document already archived in it", () => {
  const first = seedDocument("rollbackfirst");
  const second = seedDocument("rollbacksecond");
  const logBefore = archive.listArchiveLog(db).length;
  db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON document_archive_log
           WHEN NEW.document_id = ${second} BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
  try {
    assert.throws(
      () => archive.applyArchiveChange(db, { action: "archive", documentIds: [first, second], batch: "rollback", reason: "x", source: "test", withTransaction }),
      /simulated failure/
    );
  } finally {
    db.exec("DROP TRIGGER fail_second");
  }
  assert.equal(db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(first).archived_at, null, "first must roll back");
  assert.equal(archive.listArchiveLog(db).length, logBefore);
});

test("a batch archives and restores together, by batch name", async () => {
  const ids = [seedDocument("batchone"), seedDocument("batchtwo"), seedDocument("batchthree")];
  archive.applyArchiveChange(db, { action: "archive", documentIds: ids, batch: "track3-dups", reason: "duplicate", source: "test", withTransaction });
  for (const id of ids) assert.equal(getDocument(id).archiveBatch, "track3-dups");
  assert.ok(!docIdsOf(retrieveKeywordChunks("batchone batchtwo batchthree caliper", { limit: 20, maxChunksPerSource: 0 })).has(ids[0]));

  const restored = archive.applyArchiveChange(db, { action: "restore", batch: "track3-dups", source: "test", withTransaction });
  assert.deepEqual(restored.rows.map((row) => row.documentId).sort(), [...ids].sort());
  assert.ok(restored.rows.every((row) => row.chunkDigestMatches === true));
  for (const id of ids) assert.equal(getDocument(id).archivedAt, null);
});

test("repeated archive/restore is idempotent, logs each real change once, and keeps bytes identical", () => {
  const id = seedDocument("repeat");
  const before = documentFingerprint(id);
  const logBefore = archive.listArchiveLog(db, { documentId: id }).length;

  for (let round = 0; round < 3; round += 1) {
    assert.equal(archiveOne(id).rows[0].status, "archive");
    assert.equal(archiveOne(id).rows[0].status, "already_archived", "a second archive is a no-op");
    const restored = restoreOne(id);
    assert.equal(restored.rows[0].status, "restore");
    assert.equal(restored.rows[0].chunkDigestMatches, true);
    assert.equal(restoreOne(id).rows[0].status, "not_archived");
  }

  assert.equal(archive.listArchiveLog(db, { documentId: id }).length, logBefore + 6, "3 archives + 3 restores");
  assert.equal(documentFingerprint(id), before);
});

test("restore reports when the chunks changed while archived (for example a re-extraction)", () => {
  const id = seedDocument("rechunked");
  archiveOne(id);
  rebuildDocumentChunksFromPages(id, [{ pageNumber: 1, text: "rechunked new text for the caliper" }]);
  const restored = restoreOne(id);
  assert.equal(restored.rows[0].status, "restore");
  assert.equal(restored.rows[0].chunkDigestMatches, false);
});

test("archive requires a reason, and refuses an unknown action or a bad batch name", () => {
  const id = seedDocument("validation");
  assert.throws(() => archive.applyArchiveChange(db, { action: "archive", documentIds: [id], source: "test", withTransaction }), /reason/i);
  assert.throws(() => archive.planArchiveChange(db, { action: "delete", documentIds: [id] }), /action/i);
  assert.throws(() => archive.planArchiveChange(db, { action: "archive", documentIds: [id], batch: "bad name; DROP" }), /batch/i);
  assert.throws(() => archive.planArchiveChange(db, { action: "restore" }), /document ids, an operation, or a batch/i);
});

test("the library generation moves on every archive, restore, or delete and on nothing else", async () => {
  const id = seedDocument("generation");
  const start = archive.getLibraryGeneration(db);
  archive.planArchiveChange(db, { action: "archive", documentIds: [id], reason: "preview" });
  assert.equal(archive.getLibraryGeneration(db), start, "a dry run is not a change");
  archiveOne(id);
  const afterArchive = archive.getLibraryGeneration(db);
  assert.ok(afterArchive > start);
  archiveOne(id);
  assert.equal(archive.getLibraryGeneration(db), afterArchive, "a no-op is not a change");
  restoreOne(id);
  const afterRestore = archive.getLibraryGeneration(db);
  assert.ok(afterRestore > afterArchive);
  // A permanent delete is a library event too (migration 010).
  await deleteDocument(db.prepare("SELECT * FROM documents WHERE id = ?").get(id));
  assert.ok(archive.getLibraryGeneration(db) > afterRestore);
  const last = db.prepare("SELECT action, document_id, operation_id FROM document_archive_log ORDER BY id DESC LIMIT 1").get();
  assert.equal(last.action, "delete");
  assert.equal(last.document_id, id);
  assert.match(last.operation_id, /^op-/);
});

// Review of 76aabd5: deleteDocument moves the PDF aside, then takes the write
// lock. If taking the lock fails, the row is untouched -- so the PDF must come
// back to where the row says it is.
test("a delete that cannot get the write lock leaves the row AND its PDF in place", async () => {
  const id = seedDocument("lockeddelete");
  const document = db.prepare("SELECT * FROM documents WHERE id = ?").get(id);
  const pdfPath = path.join(process.env.UPLOADS_DIR, document.stored_filename);
  fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(pdfPath, "%PDF-1.4 locked delete");

  const otherWriter = new DatabaseSync(process.env.DATABASE_FILE);
  otherWriter.exec("BEGIN IMMEDIATE");
  db.exec("PRAGMA busy_timeout = 0"); // fail at once instead of waiting 5 s
  try {
    await assert.rejects(deleteDocument(document), /locked|busy/i);
  } finally {
    db.exec("PRAGMA busy_timeout = 5000");
    otherWriter.exec("ROLLBACK");
    otherWriter.close();
  }

  assert.ok(db.prepare("SELECT id FROM documents WHERE id = ?").get(id), "the row is still there");
  assert.ok(fs.existsSync(pdfPath), "the PDF is back where the row points");
  assert.ok(!db.isTransaction, "no transaction left open");
});
