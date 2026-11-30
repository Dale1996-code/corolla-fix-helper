import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";

// Coverage guard for the soft archive. Every query that reads chunks as
// EVIDENCE must apply the active-document predicate, and the corpus tools that
// mirror retrieval (the planner corpus survey, the refusal-case preconditions)
// must agree with it -- while still reading a snapshot taken before migration
// 009, which is what the live library is today.

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-coverage-"));
process.env.DATABASE_FILE = path.join(tempRoot, "coverage.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";

const { db, withTransaction } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { rebuildDocumentChunksFromPages } = await import("../src/services/documentChunkService.js");
const { applyArchiveChange } = await import("../src/services/documentArchiveService.js");
const { checkTimingBeltRefusalPrecondition, checkTurboRefusalPrecondition } = await import("../src/evals/negativeCorpusPreconditions.js");
const { loadCorpus } = await import("../src/scripts/surveyPlannerCorpus.js");

initializeDatabase();
after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

// Every source file that reads document_chunks, and why it may read archived
// documents' chunks too. A new reader must be added here on purpose: if it
// selects evidence, it must use ACTIVE_DOCUMENT_SQL instead.
const CHUNK_READERS = {
  "services/chunkRetrievalService.js": "evidence: keyword retrieval (filtered; checked below)",
  "services/chunkEmbeddingService.js": "evidence: the embedding cache (filtered; checked below); backfill embeds every chunk so restore stays exact",
  "services/documentArchiveService.js": "archive itself: chunk counts and digests",
  "services/documentChunkService.js": "writes a document's own chunks",
  "services/documentService.js": "one document's own rows (delete, embedding-pending hint)",
  "services/applicabilityBackfill.js": "backfill tags every chunk so restore stays exact",
  "services/zeroChunkRecovery.js": "repairs one document's chunks",
  "initDatabase.js": "migrations and the demo seed",
  "scripts/importFolder.js": "import bookkeeping",
  "scripts/surveyPlannerCorpus.js": "mirrors retrieval: filtered with activeDocumentSqlFor (checked below)",
  "evals/negativeCorpusPreconditions.js": "mirrors retrieval: filtered with activeDocumentSqlFor (checked below)",
  "evals/hybridRetrievalEval.js": "its own synthetic corpus",
  "scripts/analyzeOcrChunkQuality.js": "read-only diagnostic of stored text",
  "scripts/checkApplicabilityLabels.js": "read-only diagnostic of stored text",
  "scripts/diagnoseApplicability.js": "read-only diagnostic of stored text",
  "scripts/diagnoseDocumentHealth.js": "read-only diagnostic of stored text",
  "scripts/diagnoseZeroChunkDocuments.js": "read-only diagnostic of stored text",
};

function listSources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return entry.name.endsWith(".js") ? [full] : [];
  });
}

test("every source file that reads document_chunks is a known, justified reader", () => {
  const readers = listSources(srcRoot)
    .filter((file) => /from\s+document_chunks/i.test(fs.readFileSync(file, "utf8")))
    .map((file) => path.relative(srcRoot, file).split(path.sep).join("/"))
    .sort();
  assert.deepEqual(readers, Object.keys(CHUNK_READERS).sort(), "add the new reader to CHUNK_READERS, filtered if it selects evidence");
});

test("every retrieval query that joins chunks to documents applies ACTIVE_DOCUMENT_SQL", () => {
  for (const file of ["services/chunkRetrievalService.js", "services/chunkEmbeddingService.js"]) {
    const source = fs.readFileSync(path.join(srcRoot, file), "utf8");
    const joins = [...source.matchAll(/`[^`]*FROM document_chunks\s+JOIN documents[^`]*`/g)].map((match) => match[0]);
    assert.ok(joins.length > 0, `${file}: no retrieval join found; the guard is looking at the wrong thing`);
    for (const query of joins) {
      assert.match(query, /\$\{ACTIVE_DOCUMENT_SQL\}/, `${file}: a retrieval query skips the archive filter:\n${query}`);
    }
  }
});

const vehicleId = db.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
const beltDocument = Number(
  db
    .prepare(
      `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, system, document_type)
       VALUES (?, 'Belt engine manual', 'belt.pdf', 'belt.pdf', 'Engine', 'Repair Manual')`
    )
    .run(vehicleId).lastInsertRowid
);
rebuildDocumentChunksFromPages(beltDocument, [{ pageNumber: 1, text: "Replace the timing belt every 60,000 miles. Turbo boost 12 psi." }]);
const change = (action) =>
  applyArchiveChange(db, { action, documentIds: [beltDocument], reason: "other engine", source: "test", withTransaction });

test("the refusal-case preconditions ignore archived documents", () => {
  assert.equal(checkTimingBeltRefusalPrecondition(db).stale, true, "control: an active timing-belt page makes the premise stale");
  assert.equal(checkTurboRefusalPrecondition(db).stale, true);
  change("archive");
  assert.equal(checkTimingBeltRefusalPrecondition(db).stale, false, "an archived page is never evidence");
  assert.equal(checkTurboRefusalPrecondition(db).stale, false);
  change("restore");
  assert.equal(checkTimingBeltRefusalPrecondition(db).stale, true);
});

test("the planner corpus survey reads the active library only", () => {
  assert.ok(loadCorpus(db).chunks.some((chunk) => chunk.documentId === beltDocument));
  change("archive");
  const corpus = loadCorpus(db);
  assert.ok(!corpus.chunks.some((chunk) => chunk.documentId === beltDocument));
  assert.ok(!corpus.documents.has(beltDocument));
  change("restore");
});

test("both still read a snapshot taken before migration 009, treating every document as active", () => {
  const legacy = path.join(tempRoot, "legacy.db");
  db.exec(`VACUUM INTO '${legacy.replace(/'/g, "''")}'`);
  const copy = new DatabaseSync(legacy);
  copy.exec("DROP TABLE document_archive_log");
  for (const column of ["archived_at", "archived_reason", "archive_batch"]) copy.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  copy.close();

  const readOnly = new DatabaseSync(legacy, { readOnly: true });
  try {
    assert.equal(checkTimingBeltRefusalPrecondition(readOnly).stale, true);
    assert.ok(loadCorpus(readOnly).chunks.some((chunk) => chunk.documentId === beltDocument));
  } finally {
    readOnly.close();
  }
});
