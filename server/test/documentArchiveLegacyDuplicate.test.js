import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import request from "supertest";

// Codex review of PR #211, finding 4. Migration 007 gives a stored file
// fingerprint (file_md5, unique) to only ONE of two older uploads with the same
// bytes; the other keeps NULL. Archive the hashless copy, delete the one that
// holds the fingerprint, and the same bytes then uploaded or bulk-imported came
// back as a NEW active document while the archived copy stayed archived.
//
// The sequence below is the review's, through the real paths: the real
// migration 007 backfill, the archive and delete routes, the upload route, and
// the bulk importer.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-legacy-duplicate-"));
process.env.DATABASE_FILE = path.join(tempRoot, "legacy.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { createApp } = await import("../src/app.js");
const { db } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { importPdfFolder } = await import("../src/scripts/importFolder.js");

const app = createApp({ clientDistDir: path.join(tempRoot, "no-dist") });
const SAMPLE_PDF = fs.readFileSync(path.join(testDir, "fixtures", "sample-maintenance-schedule.pdf"));

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const vehicleId = db.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
function legacyRow(storedFilename, bytes) {
  if (bytes) fs.writeFileSync(path.join(process.env.UPLOADS_DIR, storedFilename), bytes);
  return Number(
    db
      .prepare(
        `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, file_path, system, document_type, extraction_status, file_md5)
         VALUES (?, ?, ?, ?, ?, 'Engine', 'Repair Manual', 'completed', NULL)`
      )
      .run(vehicleId, `Legacy ${storedFilename}`, storedFilename, storedFilename, `server/uploads/${storedFilename}`).lastInsertRowid
  );
}
const upload = () =>
  request(app)
    .post("/api/documents/upload")
    .field("title", "Same bytes again")
    .field("system", "Engine")
    .field("documentType", "manual")
    .attach("pdfFile", SAMPLE_PDF, { filename: "again.pdf", contentType: "application/pdf" });
const count = () => db.prepare("SELECT COUNT(*) AS c FROM documents").get().c;
const row = (id) => db.prepare("SELECT * FROM documents WHERE id = ?").get(id);

// Two older uploads with identical bytes, plus one whose file is gone, then the
// real migration 007 backfill (re-run by forgetting it ran).
const holder = legacyRow("legacy-holder.pdf", SAMPLE_PDF);
const hashless = legacyRow("legacy-copy.pdf", SAMPLE_PDF);
const fileGone = legacyRow("legacy-missing-file.pdf", null);
db.prepare("DELETE FROM schema_migrations WHERE name = '007_backfill_upload_file_md5'").run();
initializeDatabase();

test("setup: migration 007 fingerprinted only one of the two identical uploads", () => {
  assert.ok(row(holder).file_md5);
  assert.equal(row(hashless).file_md5, null);
  assert.equal(row(fileGone).file_md5, null);
});

let hashlessBefore;

test("the review's sequence: archive the hashless copy, delete the fingerprint holder", async () => {
  const archived = await request(app).post(`/api/documents/${hashless}/archive`).send({ reason: "duplicate of legacy holder" });
  assert.equal(archived.status, 200, JSON.stringify(archived.body));
  const deleted = await request(app).delete(`/api/documents/${holder}`);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.equal(row(holder), undefined);
  hashlessBefore = row(hashless);
});

test("uploading the same bytes is a 409 naming the archived hashless copy, not a new active document", async () => {
  const before = count();
  const response = await upload();
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.existingDocument.id, hashless);
  assert.equal(response.body.existingDocument.archived, true);
  assert.equal(count(), before, "no new document");
});

test("bulk import of the same bytes skips it as a duplicate of the archived hashless copy", async () => {
  const sourceDir = path.join(tempRoot, "import-source");
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "same-bytes.pdf"), SAMPLE_PDF);
  const before = count();
  const report = await importPdfFolder(sourceDir, { system: "Reference", documentType: "Repair Manual", source: "Legacy test" });
  assert.equal(report.imported, 0);
  assert.equal(report.results.skipped[0].reason, "duplicate_md5");
  assert.equal(report.results.skipped[0].existingDocumentId, hashless);
  assert.equal(report.results.skipped[0].existingDocumentArchived, true);
  assert.equal(count(), before);
});

test("the archived copy itself is untouched: still archived, row byte-identical", () => {
  assert.deepEqual(row(hashless), hashlessBefore);
});

test("positive control: after a restore, the same bytes are refused as an ACTIVE duplicate", async () => {
  const restored = await request(app).post(`/api/documents/${hashless}/restore`).send({});
  assert.equal(restored.status, 200);
  const response = await upload();
  assert.equal(response.status, 409);
  assert.equal(response.body.existingDocument.id, hashless);
  assert.equal(response.body.existingDocument.archived, false);
});
