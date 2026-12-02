import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";

// Follow-up review of fc32b95: fc32b95 edited migration 009 in place to add
// `operation_id`, which strands any database that had already recorded the
// ORIGINAL 009 (e6fa1ae). Migration 009 is restored to its original definition,
// and migration 010 rebuilds the log so it (a) has `operation_id` and (b)
// accepts `delete` events. It must upgrade all three kinds of database without
// losing or rewriting history, and without inventing operation ids for rows
// written before operations existed.
//
// Every database here is synthetic. Each upgrade is a real app start-up in a
// child process.

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(serverRoot, "src", "scripts", "libraryArchive.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-migration-"));
const uploadsDir = path.join(tempRoot, "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

const initModule = pathToFileURL(path.join(serverRoot, "src", "initDatabase.js")).href;
const databaseModule = pathToFileURL(path.join(serverRoot, "src", "database.js")).href;
const environment = (databaseFile) => ({ ...process.env, DATABASE_FILE: databaseFile, UPLOADS_DIR: uploadsDir, OPENAI_API_KEY: "" });

function startApp(databaseFile) {
  const script = `const m = await import(${JSON.stringify(initModule)}); m.initializeDatabase(); (await import(${JSON.stringify(databaseModule)})).closeDatabase();`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: serverRoot, encoding: "utf8", env: environment(databaseFile) });
  assert.equal(result.status, 0, `app start-up failed: ${result.stderr}`);
}
const runCli = (databaseFile, args) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: serverRoot, encoding: "utf8", env: environment(databaseFile) });

// The log table exactly as each earlier revision of migration 009 created it.
const ORIGINAL_009_LOG = `
  CREATE TABLE document_archive_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('archive', 'restore')),
    batch TEXT,
    reason TEXT,
    source TEXT NOT NULL,
    chunk_count INTEGER NOT NULL,
    chunk_digest TEXT NOT NULL,
    file_md5 TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_document_archive_log_document ON document_archive_log (document_id, id);`;
const REVISED_009_LOG = `
  CREATE TABLE document_archive_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('archive', 'restore')),
    batch TEXT,
    reason TEXT,
    source TEXT NOT NULL,
    chunk_count INTEGER NOT NULL,
    chunk_digest TEXT NOT NULL,
    file_md5 TEXT,
    operation_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_document_archive_log_document ON document_archive_log (document_id, id);
  CREATE INDEX idx_document_archive_log_operation ON document_archive_log (operation_id);`;

const HISTORY_COLUMNS = "id, document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, created_at";

// A current database with three documents, as the template for each fixture.
const template = path.join(tempRoot, "template.db");
startApp(template);
const documentIds = [];
{
  const database = new DatabaseSync(template);
  const vehicleId = database.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
  for (const word of ["alpha", "beta", "gamma"]) {
    const id = Number(
      database
        .prepare("INSERT INTO documents (vehicle_id, title, original_filename, system, document_type) VALUES (?, ?, ?, 'Brakes', 'Repair Manual')")
        .run(vehicleId, `${word} manual`, `${word}.pdf`).lastInsertRowid
    );
    database.prepare("INSERT INTO document_chunks (document_id, page_number, chunk_index, chunk_text) VALUES (?, 1, 0, ?)").run(id, `${word} text`);
    documentIds.push(id);
  }
  database.close();
}
const [alpha, beta, gamma] = documentIds;
const OLD_OPERATION = "op-20261130T120000Z-0000000a";

/**
 * A copy of the template as an earlier revision left it: `variant` is "007"
 * (before the archive), "original-009" (e6fa1ae), or "revised-009" (fc32b95).
 * The 009 variants carry history: alpha archived under batch "track1", beta
 * archived and restored.
 */
function fixture(name, variant) {
  const file = path.join(tempRoot, `${name}.db`);
  fs.copyFileSync(template, file);
  const database = new DatabaseSync(file);
  database.exec("DROP TABLE document_archive_log");
  database.prepare("DELETE FROM schema_migrations WHERE name LIKE '010_%'").run();

  if (variant === "007") {
    for (const column of ["archived_at", "archived_reason", "archive_batch"]) database.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
    for (const column of ["scope_at_start", "scope_version"]) database.exec(`ALTER TABLE document_chunks DROP COLUMN ${column}`);
    database.prepare("DELETE FROM schema_migrations WHERE name IN ('008_document_chunk_applicability_scope', '009_document_archive')").run();
  } else {
    const revised = variant === "revised-009";
    database.exec(revised ? REVISED_009_LOG : ORIGINAL_009_LOG);
    const insert = database.prepare(
      `INSERT INTO document_archive_log (document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, created_at${revised ? ", operation_id" : ""})
       VALUES (?, ?, ?, ?, 'cli', 1, ?, NULL, ?${revised ? ", ?" : ""})`
    );
    const rows = [
      [alpha, "archive", "track1", "other plant", "digest-a", "2026-11-29T10:00:00.000Z", OLD_OPERATION],
      [beta, "archive", "track1", "other plant", "digest-b", "2026-11-29T10:00:00.000Z", OLD_OPERATION],
      [beta, "restore", "track1", null, "digest-b", "2026-11-29T11:00:00.000Z", "op-20261129T110000Z-0000000b"],
    ];
    for (const row of rows) insert.run(...(revised ? row : row.slice(0, 6)));
    database.prepare("UPDATE documents SET archived_at = '2026-11-29T10:00:00.000Z', archived_reason = 'other plant', archive_batch = 'track1' WHERE id = ?").run(alpha);
  }

  database.close();
  return file;
}

function inspect(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return {
      migrations: database.prepare("SELECT name FROM schema_migrations ORDER BY name").all().map((row) => row.name),
      history: database.prepare(`SELECT ${HISTORY_COLUMNS} FROM document_archive_log ORDER BY id`).all().map((row) => ({ ...row })),
      operations: database
        .prepare(
          `SELECT id, ${database.prepare("PRAGMA table_info(document_archive_log)").all().some((c) => c.name === "operation_id") ? "operation_id" : "NULL AS operation_id"} FROM document_archive_log ORDER BY id`
        )
        .all()
        .map((row) => ({ ...row })),
      sequence: database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'document_archive_log'").get()?.seq ?? 0,
      indexes: database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'document_archive_log' ORDER BY name")
        .all()
        .map((row) => row.name),
      integrity: database.prepare("PRAGMA integrity_check").get().integrity_check,
    };
  } finally {
    database.close();
  }
}
const archivedAt = (file, id) => {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database.prepare("SELECT archived_at FROM documents WHERE id = ?").get(id).archived_at;
  } finally {
    database.close();
  }
};
const acceptsDeleteEvents = (file) => {
  const database = new DatabaseSync(file);
  try {
    database.exec("BEGIN");
    database
      .prepare("INSERT INTO document_archive_log (document_id, action, source, chunk_count, chunk_digest) VALUES (?, 'delete', 'test', 0, 'x')")
      .run(gamma);
    return true;
  } catch {
    return false;
  } finally {
    if (database.isTransaction) database.exec("ROLLBACK");
    database.close();
  }
};
const undoArgs = (stdout) => stdout.match(/^Undo: npm run library:archive -- (.+)$/m)[1].trim().split(/\s+/);

test("a migration-007 database upgrades through 008, 009 and 010 and archives with operation ids", () => {
  const file = fixture("from-007", "007");
  startApp(file);
  const after = inspect(file);
  assert.ok(["008_document_chunk_applicability_scope", "009_document_archive", "010_document_archive_log_events"].every((name) => after.migrations.includes(name)));
  assert.deepEqual(after.history, []);
  assert.equal(after.integrity, "ok");
  assert.ok(acceptsDeleteEvents(file));

  const archived = runCli(file, ["--archive", "--apply", "--document-id", String(gamma), "--reason", "test"]);
  assert.equal(archived.status, 0, archived.stderr);
  assert.equal(runCli(file, undoArgs(archived.stdout)).status, 0);
  assert.equal(archivedAt(file, gamma), null);
});

test("a database that applied the ORIGINAL migration 009 keeps its history and gains operations and delete events", () => {
  const file = fixture("original-009", "original-009");
  const before = inspect(file);
  startApp(file);
  const after = inspect(file);

  assert.equal(after.migrations.filter((name) => name.startsWith("010_")).length, 1);
  assert.deepEqual(after.history, before.history, "every history row, id and value, is kept");
  assert.ok(after.operations.every((row) => row.operation_id === null), "no operation id is invented for history written before operations existed");
  assert.ok(after.sequence >= before.sequence, "ids are never reused");
  assert.deepEqual(after.indexes, ["idx_document_archive_log_document", "idx_document_archive_log_operation"]);
  assert.equal(after.integrity, "ok");
  assert.ok(acceptsDeleteEvents(file));

  // Old batches still restore by label; new runs get an exact Undo.
  const whole = runCli(file, ["--restore", "--apply", "--batch", "track1"]);
  assert.equal(whole.status, 0, whole.stderr);
  assert.equal(archivedAt(file, alpha), null);
  const archived = runCli(file, ["--archive", "--apply", "--document-id", String(beta), "--reason", "new run"]);
  assert.equal(archived.status, 0, archived.stderr);
  assert.equal(runCli(file, undoArgs(archived.stdout)).status, 0);
  assert.equal(archivedAt(file, beta), null);
  assert.ok(inspect(file).history[3].id > before.history[2].id, "new rows continue after the old ids");
});

test("a database that applied the REVISED migration 009 keeps its operation ids, and an old Undo still works", () => {
  const file = fixture("revised-009", "revised-009");
  const before = inspect(file);
  startApp(file);
  const after = inspect(file);

  assert.deepEqual(after.history, before.history);
  assert.deepEqual(after.operations, before.operations, "operation ids carried over unchanged");
  assert.equal(after.integrity, "ok");
  assert.ok(acceptsDeleteEvents(file));

  const undo = runCli(file, ["--restore", "--apply", "--operation", OLD_OPERATION]);
  assert.equal(undo.status, 0, undo.stderr);
  assert.match(undo.stdout, /Restored: 1 document /, "alpha only: beta was already restored");
  assert.equal(archivedAt(file, alpha), null);
});

test("starting the app twice applies migration 010 once and changes nothing the second time", () => {
  const file = fixture("twice", "original-009");
  startApp(file);
  const first = inspect(file);
  startApp(file);
  assert.deepEqual(inspect(file), first);
});

// --- Review of 76aabd5: the command on databases not yet at migration 010 ---------
//
// The archive command never upgrades a database. On one that is not at 010 it
// must not report success it could not have had, and its read-only modes must
// either read the old layout or say plainly that an upgrade is needed.

const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("on a revised-009 database, an operation Undo refuses (exit 1) instead of reporting a successful no-op", () => {
  const file = fixture("cli-revised-undo", "revised-009");
  const before = sha(file);
  for (const args of [
    ["--restore", "--apply", "--operation", OLD_OPERATION],
    ["--restore", "--operation", OLD_OPERATION],
  ]) {
    const result = runCli(file, args);
    assert.equal(result.status, 1, `${args.join(" ")}: must not exit 0`);
    assert.match(result.stdout + result.stderr, /not upgraded/i);
    assert.doesNotMatch(result.stdout, /nothing to change/i);
  }
  assert.equal(sha(file), before);
});

test("--apply on a database not at 010 refuses before reporting a no-op", () => {
  const file = fixture("cli-original-noop", "original-009");
  const before = sha(file);
  // alpha is already archived there: before the fix this printed "nothing to change", exit 0.
  const result = runCli(file, ["--archive", "--apply", "--document-id", String(alpha), "--reason", "again"]);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /not upgraded/i);
  assert.equal(sha(file), before);
});

test("--log reads an original-009 database's history, read-only; filtering by operation says an upgrade is needed", () => {
  const file = fixture("cli-original-log", "original-009");
  const before = sha(file);
  const log = runCli(file, ["--log"]);
  assert.equal(log.status, 0, log.stderr);
  assert.match(log.stdout, /3 entries/);
  assert.match(log.stdout, /operation=-/);

  const byOperation = runCli(file, ["--log", "--operation", OLD_OPERATION]);
  assert.equal(byOperation.status, 1);
  assert.match(byOperation.stderr, /not upgraded/i);
  assert.equal(sha(file), before, "read-only");
});

// --- Review of 4accb85: an operation-filtered log needs migration 010 -------------

test("--log --operation refuses on a pre-009 and a revised-009 database; plain --log still reads both", () => {
  for (const [name, variant, entries] of [
    ["cli-007-log", "007", /no entries/],
    ["cli-revised-log", "revised-009", /3 entries/],
  ]) {
    const file = fixture(name, variant);
    const before = sha(file);

    const byOperation = runCli(file, ["--log", "--operation", OLD_OPERATION]);
    assert.equal(byOperation.status, 1, `${variant}: an operation-filtered log must not report success`);
    assert.match(byOperation.stderr, /not upgraded/i);

    const plain = runCli(file, ["--log"]);
    assert.equal(plain.status, 0, `${variant}: ${plain.stderr}`);
    assert.match(plain.stdout, entries);
    assert.equal(sha(file), before, `${variant}: read-only`);
  }
});
