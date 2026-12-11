import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import request from "supertest";

// GET /api/documents/:id/file is how every PDF opens. Five real documents
// answered 500 because their names hold an em dash or "❗️": Node refuses a
// header value with a character above U+00FF, so setting Content-Disposition
// threw before a byte was sent. These tests upload through the real app and
// read the file back.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-file-route-"));
process.env.DATABASE_FILE = path.join(tempRoot, "file-route.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";
process.env.NETWORK_MODE = "0";
process.env.OCR_ENABLED = "false";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { createApp } = await import("../src/app.js");
const { db } = await import("../src/database.js");

const app = createApp({ clientDistDir: path.join(tempRoot, "no-dist") });
const SAMPLE_PDF = fs.readFileSync(path.join(testDir, "fixtures", "sample-maintenance-schedule.pdf"));

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

// Each upload carries different bytes: the app refuses the same bytes twice.
let uploads = 0;

async function upload(filename) {
  uploads += 1;
  const bytes = Buffer.concat([SAMPLE_PDF, Buffer.from(`\n% copy ${uploads}\n`)]);
  const response = await request(app)
    .post("/api/documents/upload")
    .field("title", `File route sample ${uploads}`)
    .field("system", "Engine")
    .field("documentType", "manual")
    .attach("pdfFile", bytes, { filename, contentType: "application/pdf" });

  assert.equal(response.status, 201, JSON.stringify(response.body));
  return { document: response.body.document, bytes };
}

const storedNameOf = (id) => db.prepare("SELECT stored_filename FROM documents WHERE id = ?").get(id).stored_filename;
const filenameStar = (header) => /filename\*=UTF-8''([^;]*)$/.exec(header)?.[1];

test("a PDF named with an emoji and its variation selector opens inline, byte for byte", async () => {
  const name = "❗️TSB-Engine-Control.pdf";
  const { document, bytes } = await upload(name);

  assert.equal(document.originalFilename, name, "the upload keeps its real name, not a Latin-1 misreading");
  assert.match(storedNameOf(document.id), /^❗️TSB-Engine-Control-\d+-[a-z0-9]+\.pdf$/, "the stored name keeps it too");

  const file = await request(app).get(`/api/documents/${document.id}/file`).buffer(true);

  assert.equal(file.status, 200);
  assert.ok(Buffer.from(file.body).equals(bytes));
  assert.equal(file.headers["content-type"], "application/pdf");
  assert.equal(file.headers["x-content-type-options"], "nosniff");
  assert.match(file.headers["content-disposition"], /^inline; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(filenameStar(file.headers["content-disposition"])), name);
});

test("a PDF whose name holds an em dash opens too", async () => {
  const name = "Fuel System — Wiring.pdf";
  const { document } = await upload(name);

  const file = await request(app).get(`/api/documents/${document.id}/file`);

  assert.equal(file.status, 200);
  assert.equal(decodeURIComponent(filenameStar(file.headers["content-disposition"])), name);
});

test("an ASCII name is served with exactly the header it had before", async () => {
  const { document } = await upload("sample-maintenance-schedule.pdf");

  const file = await request(app).get(`/api/documents/${document.id}/file`);

  assert.equal(file.status, 200);
  assert.equal(
    file.headers["content-disposition"],
    `inline; filename="${storedNameOf(document.id)}"; filename*=UTF-8''sample-maintenance-schedule.pdf`
  );
});

test("a document saved long ago as application/octet-stream is still served as a PDF that opens in the browser", async () => {
  const { document } = await upload("legacy-upload.pdf");
  db.prepare("UPDATE documents SET file_type = 'application/octet-stream' WHERE id = ?").run(document.id);

  const file = await request(app).get(`/api/documents/${document.id}/file`);

  assert.equal(file.status, 200);
  assert.equal(file.headers["content-type"], "application/pdf");
});

test("a hostile original name cannot add a header or break the quoted fallback", async () => {
  const { document } = await upload("plain.pdf");
  db.prepare("UPDATE documents SET original_filename = ? WHERE id = ?").run(
    'evil"; filename="x.exe\r\nSet-Cookie: a=b.pdf',
    document.id
  );

  const file = await request(app).get(`/api/documents/${document.id}/file`);

  assert.equal(file.status, 200);
  assert.equal(file.headers["set-cookie"], undefined);
  // One quoted fallback with no quote or backslash inside, then filename* in RFC 8187 attr-chars.
  assert.match(file.headers["content-disposition"], /^(inline|attachment); filename="[^"\\]*"; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]*$/);
});

test("a document whose PDF is missing from disk answers 404 with a reason, not 500", async () => {
  const { document } = await upload("❗️gone.pdf");
  fs.rmSync(path.join(process.env.UPLOADS_DIR, storedNameOf(document.id)));

  const file = await request(app).get(`/api/documents/${document.id}/file`);

  assert.equal(file.status, 404);
  assert.match(file.body.error, /not found on disk/i);
});
