import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import request from "supertest";

// The soft archive over HTTP, plus the import path: archiving and restoring by
// route, what stays reachable for history (the document by id, its PDF, a
// checklist's provenance), what leaves the active library (list, search,
// dashboard), and that uploading or bulk-importing the same bytes again can
// never reactivate or duplicate an archived document.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-routes-"));
process.env.DATABASE_FILE = path.join(tempRoot, "archive-routes.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";
process.env.NETWORK_MODE = "0";
process.env.OCR_ENABLED = "false";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { createApp } = await import("../src/app.js");
const { db } = await import("../src/database.js");
const { importPdfFolder } = await import("../src/scripts/importFolder.js");

const app = createApp({ clientDistDir: path.join(tempRoot, "no-dist") });
const SAMPLE_PDF = fs.readFileSync(path.join(testDir, "fixtures", "sample-maintenance-schedule.pdf"));

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const upload = (title) =>
  request(app)
    .post("/api/documents/upload")
    .field("title", title)
    .field("system", "Engine")
    .field("documentType", "manual")
    .attach("pdfFile", SAMPLE_PDF, { filename: "sample-maintenance-schedule.pdf", contentType: "application/pdf" });

let documentId;

test("setup: upload a document and link it to a checklist as provenance", async () => {
  const response = await upload("Archive route sample");
  assert.equal(response.status, 201, JSON.stringify(response.body));
  documentId = response.body.document.id;
  assert.equal(response.body.document.archivedAt, null);

  const checklist = await request(app).post("/api/repair-checklists").send({ title: "Brake job" });
  assert.equal(checklist.status, 201, JSON.stringify(checklist.body));
  db.prepare(
    "INSERT INTO repair_checklist_documents (repair_checklist_id, document_id, document_title, page_number) VALUES (?, ?, ?, 1)"
  ).run(checklist.body.checklist.id, documentId, "Archive route sample");
});

test("POST /api/documents/:id/archive needs a reason, archives, and is idempotent", async () => {
  const noReason = await request(app).post(`/api/documents/${documentId}/archive`).send({});
  assert.equal(noReason.status, 400);

  const archived = await request(app).post(`/api/documents/${documentId}/archive`).send({ reason: "Except TMC Made diagram" });
  assert.equal(archived.status, 200, JSON.stringify(archived.body));
  assert.equal(archived.body.change.status, "archive");
  assert.ok(archived.body.document.archivedAt);
  assert.equal(archived.body.document.archivedReason, "Except TMC Made diagram");

  const again = await request(app).post(`/api/documents/${documentId}/archive`).send({ reason: "again" });
  assert.equal(again.status, 200);
  assert.equal(again.body.change.status, "already_archived");

  const missing = await request(app).post("/api/documents/999999/archive").send({ reason: "x" });
  assert.equal(missing.status, 404);
});

test("history stays reachable: the document by id, its PDF, and the checklist's provenance", async () => {
  const byId = await request(app).get(`/api/documents/${documentId}`);
  assert.equal(byId.status, 200);
  assert.ok(byId.body.document.archivedAt);

  const file = await request(app).get(`/api/documents/${documentId}/file`);
  assert.equal(file.status, 200);

  const checklists = await request(app).get("/api/repair-checklists");
  const sources = checklists.body.checklists.flatMap((checklist) => checklist.sources);
  assert.ok(sources.some((source) => source.documentId === documentId), "provenance must keep the link");
});

test("the active library leaves it out: list, count, search, dashboard; ?archived=only lists it", async () => {
  const list = await request(app).get("/api/documents?limit=50");
  assert.ok(!list.body.documents.some((document) => document.id === documentId));
  assert.equal(list.body.total, 0);

  const archivedList = await request(app).get("/api/documents?limit=50&archived=only");
  assert.deepEqual(archivedList.body.documents.map((document) => document.id), [documentId]);

  const search = await request(app).get("/api/search/documents?q=Archive%20route");
  assert.equal(search.status, 200);
  assert.ok(Array.isArray(search.body.results));
  assert.ok(!search.body.results.some((document) => document.id === documentId));

  const dashboard = await request(app).get("/api/dashboard");
  assert.equal(dashboard.body.summary.totalDocuments, 0);
  assert.ok(!dashboard.body.recentDocuments.some((document) => document.id === documentId));
  assert.ok(!dashboard.body.recentActivity.some((item) => item.entityType === "document" && item.entityId === documentId));
});

test("uploading the same bytes again is a 409 that names the ARCHIVED document and changes nothing", async () => {
  const before = db.prepare("SELECT COUNT(*) c FROM documents").get().c;
  const response = await upload("Re-upload of an archived PDF");
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.existingDocument.id, documentId);
  assert.equal(response.body.existingDocument.archived, true);
  assert.match(response.body.error, /archived/i);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM documents").get().c, before);
  assert.ok(db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(documentId).archived_at, "still archived");
});

test("bulk import of the same bytes skips it as a duplicate of an archived document", async () => {
  const sourceDir = path.join(tempRoot, "import-source");
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "same-bytes.pdf"), SAMPLE_PDF);
  const report = await importPdfFolder(sourceDir, { system: "Reference", documentType: "Repair Manual", source: "Archive import test" });
  assert.equal(report.imported, 0);
  assert.equal(report.results.skipped[0].reason, "duplicate_md5");
  assert.equal(report.results.skipped[0].existingDocumentId, documentId);
  assert.equal(report.results.skipped[0].existingDocumentArchived, true);
  assert.ok(db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(documentId).archived_at, "still archived");
});

test("a cross-site archive or restore is refused by the request guard", async () => {
  const forged = await request(app)
    .post(`/api/documents/${documentId}/restore`)
    .set({ Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })
    .send({});
  assert.equal(forged.status, 403);
  assert.ok(db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(documentId).archived_at);
});

test("POST /api/documents/:id/restore brings it back everywhere", async () => {
  const restored = await request(app).post(`/api/documents/${documentId}/restore`).send({});
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.change.status, "restore");
  assert.equal(restored.body.document.archivedAt, null);

  const list = await request(app).get("/api/documents?limit=50");
  assert.ok(list.body.documents.some((document) => document.id === documentId));
  // The same probes as the exclusion test, now positive, so neither can pass vacuously.
  const search = await request(app).get("/api/search/documents?q=Archive%20route");
  assert.ok(search.body.results.some((document) => document.id === documentId));
  const dashboard = await request(app).get("/api/dashboard");
  assert.equal(dashboard.body.summary.totalDocuments, 1);
  assert.ok(dashboard.body.recentDocuments.some((document) => document.id === documentId));
  assert.ok(dashboard.body.recentActivity.some((item) => item.entityType === "document" && item.entityId === documentId));
  const again = await request(app).post(`/api/documents/${documentId}/restore`).send({});
  assert.equal(again.body.change.status, "not_archived");
});
