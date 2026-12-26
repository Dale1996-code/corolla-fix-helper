import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";

// Codex review of PR #211, finding 5 (second half): the app starting while
// `npm run library:archive -- --apply` initializes the same database. Both
// processes saw a migration as pending, both ran it, and the second failed on
// schema_migrations' unique name. The pending check must be repeated after the
// write lock is taken.
//
// Deterministic: `beforeMigration` is called in exactly the window between the
// unlocked check and the lock, and the test runs a whole real app start-up in
// ANOTHER process inside that window (spawnSync blocks until it is done). No
// sleeps, no timing.

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-migration-race-"));
const databaseFile = path.join(tempRoot, "race.db");
process.env.DATABASE_FILE = databaseFile;
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "";

const initModule = pathToFileURL(path.join(serverRoot, "src", "initDatabase.js")).href;
const databaseModule = pathToFileURL(path.join(serverRoot, "src", "database.js")).href;
const startApp = `const m = await import(${JSON.stringify(initModule)}); m.initializeDatabase(); (await import(${JSON.stringify(databaseModule)})).closeDatabase();`;

function initializeInAnotherProcess() {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", startApp], {
    cwd: serverRoot,
    encoding: "utf8",
    env: { ...process.env, DATABASE_FILE: databaseFile, OPENAI_API_KEY: "" },
  });
  assert.equal(result.status, 0, `the other process failed to start: ${result.stderr}`);
}

// A database at migration 007, like the owner's live library today.
initializeInAnotherProcess();
{
  const copy = new DatabaseSync(databaseFile);
  copy.exec("DROP TABLE document_archive_log");
  for (const column of ["archived_at", "archived_reason", "archive_batch"]) copy.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  for (const column of ["scope_at_start", "scope_version"]) copy.exec(`ALTER TABLE document_chunks DROP COLUMN ${column}`);
  copy.prepare("DELETE FROM schema_migrations WHERE name IN ('008_document_chunk_applicability_scope', '009_document_archive')").run();
  copy.close();
}

const { db } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("a migration another process applies between our check and our lock is not run twice", () => {
  const raced = [];

  initializeDatabase({
    beforeMigration(name) {
      if (!raced.length) {
        raced.push(name);
        initializeInAnotherProcess(); // applies 008 and 009 and commits
      }
    },
  });

  assert.deepEqual(raced, ["008_document_chunk_applicability_scope"]);
  const names = db.prepare("SELECT name FROM schema_migrations ORDER BY name").all().map((row) => row.name);
  assert.equal(new Set(names).size, names.length, "every migration recorded once");
  assert.ok(names.includes("008_document_chunk_applicability_scope") && names.includes("009_document_archive"));
  const columns = db.prepare("PRAGMA table_info(documents)").all().map((column) => column.name);
  assert.ok(columns.includes("archived_at"));
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("positive control: with no other process, the same call applies nothing new and changes nothing", () => {
  const before = db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c;
  const called = [];
  initializeDatabase({ beforeMigration: (name) => called.push(name) });
  assert.deepEqual(called, [], "nothing pending, so the window never opens");
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c, before);
});
