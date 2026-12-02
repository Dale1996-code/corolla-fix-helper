import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";

// Codex review of PR #211, findings 3, 5 and 6, through the real command
// (`npm run library:archive`) in a child process against throwaway databases:
//
//   3. A plan CSV is read as CSV RECORDS, not lines: a quoted field may hold a
//      comma, an escaped quote, or a newline, and none of that can turn into a
//      second document id. A malformed or ambiguous plan is refused whole.
//   5. A plan the database would reject (a missing id) is refused BEFORE the
//      database is opened for writing: no migration, no byte changed.
//   6. The printed Undo reverses exactly that run, even when an earlier run used
//      the same batch label. Restoring a whole batch stays a separate command.

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(serverRoot, "src", "scripts", "libraryArchive.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-cli-safety-"));
process.env.DATABASE_FILE = path.join(tempRoot, "library.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { config } = await import("../src/config.js");
const { db } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { rebuildDocumentChunksFromPages } = await import("../src/services/documentChunkService.js");
const { parsePlanCsv } = await import("../src/scripts/libraryArchive.js");

initializeDatabase();

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const vehicleId = db.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
function seed(word) {
  const id = Number(
    db
      .prepare(
        `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, file_path, system, document_type, extraction_status, file_md5)
         VALUES (?, ?, ?, ?, ?, 'Brakes', 'Repair Manual', 'completed', ?)`
      )
      .run(vehicleId, `${word} manual`, `${word}.pdf`, `${word}.pdf`, `server/uploads/${word}.pdf`, `md5-${word}`).lastInsertRowid
  );
  rebuildDocumentChunksFromPages(id, [{ pageNumber: 1, text: `${word} brake caliper bolt torque 107 N*m` }]);
  return id;
}
const docs = Object.fromEntries(["one", "two", "three", "four", "five"].map((word) => [word, seed(word)]));

function run(args, databaseFile = config.databaseFile) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: serverRoot,
    encoding: "utf8",
    env: { ...process.env, DATABASE_FILE: databaseFile, OPENAI_API_KEY: "" },
  });
}
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const archivedAt = (id) => db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(id).archived_at;
let planCounter = 0;
function planFile(text) {
  planCounter += 1;
  const file = path.join(tempRoot, `plan-${planCounter}.csv`);
  fs.writeFileSync(file, text);
  return file;
}
function restoreAll() {
  const result = run(["--restore", "--apply", ...Object.values(docs).flatMap((id) => ["--document-id", String(id)])]);
  assert.equal(result.status, 0, result.stderr);
}

/** A copy of the database as the owner's live library is: migration 007, no 008 or 009. */
function legacy007Copy(name) {
  const file = path.join(tempRoot, `${name}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const copy = new DatabaseSync(file);
  copy.exec("DROP TABLE document_archive_log");
  for (const column of ["archived_at", "archived_reason", "archive_batch"]) copy.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  for (const column of ["scope_at_start", "scope_version"]) copy.exec(`ALTER TABLE document_chunks DROP COLUMN ${column}`);
  copy.prepare("DELETE FROM schema_migrations WHERE name IN ('008_document_chunk_applicability_scope', '009_document_archive') OR name LIKE '010_%'").run();
  copy.close();
  return file;
}

// --- Finding 3: CSV records -------------------------------------------------

test("a quoted newline inside one record is one document, not two (the review's reproduction)", () => {
  const file = planFile(`id,notes\n${docs.one},"first line\n${docs.two},second line"\n`);

  const dry = run(["--archive", "--plan", file, "--reason", "test"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Would archive: 1 document /);
  assert.match(dry.stdout, new RegExp(`Document ids: ${docs.one}$`, "m"), "the preview names the exact ids");

  const applied = run(["--archive", "--apply", "--plan", file, "--reason", "test"]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.ok(archivedAt(docs.one));
  assert.equal(archivedAt(docs.two), null, "a line inside a quoted field must never become a document id");
  restoreAll();
});

test("valid CSV is read as RFC 4180 records: quoted commas, escaped quotes, CRLF, BOM, quoted id", () => {
  const text =
    `\uFEFF"notes",ID,title\r\n` +
    `"a, b",${docs.one},"He said ""no"""\r\n` +
    `"multi\r\nline",${docs.two},plain\r\n` +
    `x,"${docs.three}",y\r\n`;
  assert.deepEqual(parsePlanCsv(text, "plan.csv"), [docs.one, docs.two, docs.three]);
  // A trailing newline is optional.
  assert.deepEqual(parsePlanCsv(`id\n${docs.four}`, "plan.csv"), [docs.four]);
});

test("a malformed or ambiguous plan is refused whole, before the database is opened", () => {
  const cases = {
    "unterminated quote": `id,notes\n${docs.one},"never closed\n${docs.two},x\n`,
    "quote inside an unquoted field": `id,notes\n${docs.one},a"b\n`,
    "text after a closing quote": `id,notes\n${docs.one},"a"b\n`,
    "too many fields": `id,notes\n${docs.one},a,b\n`,
    "too few fields": `id,notes,more\n${docs.one},a\n`,
    "no id column": `doc,notes\n${docs.one},a\n`,
    "two id columns": `id,ID\n${docs.one},${docs.two}\n`,
    "empty id": `id,notes\n,a\n`,
    "decimal id": `id\n1.0\n`,
    "exponent id": `id\n1e2\n`,
    "zero id": `id\n0\n`,
    "negative id": `id\n-3\n`,
    "hex id": `id\n0x10\n`,
    "leading zero": `id\n007\n`,
    "duplicate id": `id\n${docs.one}\n${docs.one}\n`,
    "no records": `id\n`,
    "lone carriage return": `id\r${docs.one}\n`,
  };
  const before = sha(config.databaseFile);

  for (const [name, text] of Object.entries(cases)) {
    assert.throws(() => parsePlanCsv(text, "plan.csv"), Error, name);
    const result = run(["--archive", "--apply", "--plan", planFile(text), "--reason", "test"]);
    assert.equal(result.status, 1, `${name}: must exit 1`);
    assert.match(result.stderr, /plan/i, `${name}: says what is wrong with the plan`);
  }

  assert.equal(sha(config.databaseFile), before, "no refused plan may write");
  assert.ok(Object.values(docs).every((id) => archivedAt(id) === null));
});

// --- Finding 5: no write before validation -----------------------------------

test("an --apply plan naming a missing document leaves a migration-007 database byte-identical", () => {
  const legacy = legacy007Copy("legacy-reject");
  const before = sha(legacy);

  const result = run(["--archive", "--apply", "--document-id", String(docs.one), "--document-id", "999999", "--reason", "test"], legacy);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /999999/);
  assert.match(result.stdout + result.stderr, /nothing was written/i);
  assert.equal(sha(legacy), before, "no migration may run for a refused plan");
});

// Follow-up review of fc32b95: the archive command never upgrades a database.
// Upgrades happen where every other schema change happens, at app start-up, so
// an archive request can no longer change the schema whether it is accepted or
// refused.
test("--apply refuses a database not yet upgraded to the archive schema, and writes nothing", () => {
  const legacy = legacy007Copy("legacy-not-upgraded");
  const before = sha(legacy);

  const result = run(["--archive", "--apply", "--document-id", String(docs.one), "--reason", "test"], legacy);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /not upgraded/i);
  assert.match(result.stdout + result.stderr, /start the app/i);
  assert.equal(sha(legacy), before, "no migration, no write");
});

test("an overlong reason is refused before any write, even on a migration-007 database", () => {
  const legacy = legacy007Copy("legacy-long-reason");
  const before = sha(legacy);
  const longReason = "x".repeat(501);

  for (const args of [
    ["--archive", "--apply", "--document-id", String(docs.one), "--reason", longReason],
    ["--archive", "--document-id", String(docs.one), "--reason", longReason],
  ]) {
    const result = run(args, legacy);
    assert.equal(result.status, 1, `${args[1]}: must exit 1`);
    assert.match(result.stderr, /at most 500 characters/);
  }
  assert.equal(sha(legacy), before);

  const current = sha(config.databaseFile);
  const refused = run(["--archive", "--apply", "--document-id", String(docs.one), "--reason", longReason]);
  assert.equal(refused.status, 1);
  assert.equal(sha(config.databaseFile), current, "refused on an upgraded database too, before its transaction");
  assert.equal(archivedAt(docs.one), null);
});

test("the preview and --apply share one validation of the whole request", async () => {
  const { planArchiveChange } = await import("../src/services/documentArchiveService.js");
  const bad = [
    [{ action: "archive", documentIds: [docs.one], reason: "x".repeat(501) }, /at most 500 characters/],
    [{ action: "archive", documentIds: [docs.one], reason: "  " }, /reason/i],
    [{ action: "archive", documentIds: [docs.one], reason: "ok", batch: "bad batch!" }, /batch/i],
    [{ action: "restore", operation: "op-not-an-id" }, /operation/i],
    [{ action: "restore", documentIds: [docs.one], batch: "track1" }, /one of them/i],
  ];
  for (const [request, message] of bad) {
    assert.throws(() => planArchiveChange(db, request), message, JSON.stringify(request).slice(0, 80));
  }
});

// --- Finding 6: exact Undo ----------------------------------------------------

function undoArgs(stdout) {
  const match = stdout.match(/^Undo: npm run library:archive -- (.+)$/m);
  assert.ok(match, `no Undo line in:\n${stdout}`);
  return match[1].trim().split(/\s+/);
}

test("Undo restores only its own run, even when an earlier run used the same batch label", () => {
  const first = run(["--archive", "--apply", "--document-id", String(docs.one), "--document-id", String(docs.two), "--batch", "track1", "--reason", "first"]);
  assert.equal(first.status, 0, first.stderr);
  const second = run(["--archive", "--apply", "--document-id", String(docs.three), "--batch", "track1", "--reason", "second"]);
  assert.equal(second.status, 0, second.stderr);

  const undo = run(undoArgs(second.stdout));
  assert.equal(undo.status, 0, undo.stderr);
  assert.match(undo.stdout, /Restored: 1 document /);
  assert.equal(archivedAt(docs.three), null, "the second run is undone");
  assert.ok(archivedAt(docs.one) && archivedAt(docs.two), "the first run, same label, is NOT undone");

  // Restoring the whole label is still available, as its own command.
  const whole = run(["--restore", "--apply", "--batch", "track1"]);
  assert.equal(whole.status, 0, whole.stderr);
  assert.match(whole.stdout, /Restored: 2 documents /);
  assert.ok([docs.one, docs.two, docs.three].every((id) => archivedAt(id) === null));
});

test("an old Undo never restores a document a LATER run archived again", () => {
  const first = run(["--archive", "--apply", "--document-id", String(docs.four), "--reason", "first"]);
  const oldUndo = undoArgs(first.stdout);
  assert.equal(run(oldUndo).status, 0);
  assert.equal(archivedAt(docs.four), null);

  const second = run(["--archive", "--apply", "--document-id", String(docs.four), "--reason", "again"]);
  assert.equal(second.status, 0, second.stderr);

  const replay = run(oldUndo);
  assert.equal(replay.status, 0, replay.stderr);
  assert.match(replay.stdout, /found nothing to change, so nothing was written/);
  assert.match(replay.stdout, /Would restore: 0 documents/);
  assert.ok(archivedAt(docs.four), "the later archive stands");

  assert.equal(run(undoArgs(second.stdout)).status, 0);
  assert.equal(archivedAt(docs.four), null);
});

test("repeated archive and undo cycles stay exact and log every change", () => {
  for (let cycle = 0; cycle < 3; cycle += 1) {
    const archived = run(["--archive", "--apply", "--document-id", String(docs.five), "--batch", "cycle", "--reason", `cycle ${cycle}`]);
    assert.equal(archived.status, 0, archived.stderr);
    const undo = run(undoArgs(archived.stdout));
    assert.match(undo.stdout, /Restored: 1 document /);
    assert.match(undo.stdout, /Chunks unchanged since archiving: 1 of 1/);
  }
  const log = db.prepare("SELECT action, operation_id FROM document_archive_log WHERE document_id = ? ORDER BY id").all(docs.five);
  assert.equal(log.length, 6);
  assert.equal(new Set(log.map((row) => row.operation_id)).size, 6, "each run is its own operation");
});
