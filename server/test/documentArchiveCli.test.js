import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";

// `npm run library:archive` as the owner runs it: a child process against a
// throwaway database. This test process plays the running app: it holds a warm
// embedding cache on the same file, and must stop returning a document the
// moment the CLI (another process) archives it. Also: backups carry the archive
// state, and a pre-009 database upgrades with every document active.

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(serverRoot, "src", "scripts", "libraryArchive.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-archive-cli-"));
process.env.DATABASE_FILE = path.join(tempRoot, "library.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.OPENAI_API_KEY = "test-key";
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { config } = await import("../src/config.js");
const { db } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { float32ArrayToBuffer } = await import("../src/services/chunkEmbeddingService.js");
const { retrieveRelevantChunks } = await import("../src/services/chunkRetrievalService.js");
const { rebuildDocumentChunksFromPages } = await import("../src/services/documentChunkService.js");

initializeDatabase();

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const vehicleId = db.prepare("SELECT id FROM vehicles LIMIT 1").get().id;
const vector = (index) => {
  const value = new Float32Array(config.openAiEmbeddingDimensions);
  value[index] = 1;
  return value;
};
function seed(word, vectorIndex) {
  const id = Number(
    db
      .prepare(
        `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, file_path, system, document_type, extraction_status, file_md5)
         VALUES (?, ?, ?, ?, ?, 'Brakes', 'Repair Manual', 'completed', ?)`
      )
      .run(vehicleId, `${word} manual`, `${word}.pdf`, `${word}.pdf`, `server/uploads/${word}.pdf`, `md5-${word}`).lastInsertRowid
  );
  fs.writeFileSync(path.join(process.env.UPLOADS_DIR, `${word}.pdf`), `%PDF-1.4 ${word}`);
  rebuildDocumentChunksFromPages(id, [{ pageNumber: 1, text: `${word} brake caliper bolt torque 107 N*m` }]);
  db.prepare("UPDATE document_chunks SET embedding = ?, embedding_version = ? WHERE document_id = ?").run(
    float32ArrayToBuffer(vector(vectorIndex)),
    config.openAiEmbeddingVersion,
    id
  );
  return id;
}
const alpha = seed("alphaplant", 3);
const beta = seed("betaplant", 4);
const gamma = seed("gammakept", 5);

const planFile = path.join(tempRoot, "track1.csv");
fs.writeFileSync(planFile, `\uFEFFid,original_filename,evidence\n${alpha},alphaplant.pdf,"Except TMC, title"\n${beta},betaplant.pdf,title\n`);

function run(args, databaseFile = config.databaseFile) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: serverRoot,
    encoding: "utf8",
    env: { ...process.env, DATABASE_FILE: databaseFile, OPENAI_API_KEY: "" },
  });
}
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
/** Start the app against a database in another process: the only thing that upgrades it. */
function startApp(databaseFile) {
  const initModule = JSON.stringify(pathToFileURL(path.join(serverRoot, "src", "initDatabase.js")).href);
  const databaseModule = JSON.stringify(pathToFileURL(path.join(serverRoot, "src", "database.js")).href);
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `const m = await import(${initModule}); m.initializeDatabase(); (await import(${databaseModule})).closeDatabase();`],
    { cwd: serverRoot, encoding: "utf8", env: { ...process.env, DATABASE_FILE: databaseFile, OPENAI_API_KEY: "" } }
  );
  assert.equal(result.status, 0, result.stderr);
}
const archivedAt = (id) => db.prepare("SELECT archived_at FROM documents WHERE id = ?").get(id).archived_at;
const retrievedIds = async (index) =>
  new Set(
    (await retrieveRelevantChunks("brake caliper bolt torque", { createQueryEmbedding: async () => vector(index), limit: 20, maxChunksPerSource: 0 })).map(
      (chunk) => chunk.documentId
    )
  );

test("the dry run (the default) writes nothing, even to a database that predates migration 009", () => {
  const legacy = path.join(tempRoot, "legacy.db");
  db.exec(`VACUUM INTO '${legacy.replace(/'/g, "''")}'`);
  const copy = new DatabaseSync(legacy);
  copy.exec("DROP TABLE document_archive_log");
  for (const column of ["archived_at", "archived_reason", "archive_batch"]) copy.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  copy.prepare("DELETE FROM schema_migrations WHERE name = '009_document_archive' OR name LIKE '010_%'").run();
  copy.close();
  const before = sha(legacy);

  const result = run(["--archive", "--plan", planFile, "--batch", "track1", "--reason", "other plant"], legacy);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN/);
  assert.match(result.stdout, /Would archive: 2 documents/);
  assert.match(result.stdout, /not upgraded to the archive schema yet \(migrations 009 and 010\)/);
  assert.equal(sha(legacy), before, "a dry run must not migrate or write");
});

test("--apply archives the plan as one batch while the app's warm cache is live, and the app stops returning them", async () => {
  assert.ok((await retrievedIds(3)).has(alpha), "warm the cache with alpha in it");

  const result = run(["--archive", "--apply", "--plan", planFile, "--batch", "track1", "--reason", "Except TMC Made"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /APPLIED/);
  assert.match(result.stdout, /Archived: 2 documents/);

  assert.ok(archivedAt(alpha) && archivedAt(beta));
  assert.equal(archivedAt(gamma), null);
  const ids = await retrievedIds(3);
  assert.ok(!ids.has(alpha) && !ids.has(beta), "the running app must not serve archived chunks from its cache");
  assert.ok(ids.has(gamma));

  const log = db.prepare("SELECT document_id, action, batch, reason, source FROM document_archive_log ORDER BY id").all();
  assert.deepEqual(
    log.map((row) => [row.document_id, row.action, row.batch, row.source]),
    [[alpha, "archive", "track1", "cli"], [beta, "archive", "track1", "cli"]]
  );
  assert.ok(fs.existsSync(path.join(process.env.UPLOADS_DIR, "alphaplant.pdf")), "the PDF stays");
});

test("--log prints the audit log for a batch", () => {
  const result = run(["--log", "--batch", "track1"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`archive\\s+#${alpha}`));
  assert.match(result.stdout, new RegExp(`archive\\s+#${beta}`));
});

test("a plan naming a missing document fails whole and writes nothing", () => {
  const badPlan = path.join(tempRoot, "bad.csv");
  fs.writeFileSync(badPlan, `id\n${gamma}\n987654\n`);
  const result = run(["--archive", "--apply", "--plan", badPlan, "--reason", "x"]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^Library archive: REFUSED: nothing was written\.$/m);
  assert.match(result.stdout, /^Missing \(no such document\): 987654$/m);
  assert.match(result.stdout, /^Refused: the plan names a document that does not exist, so nothing was written\.$/m);
  assert.equal(archivedAt(gamma), null);
});

test("--restore --document-id brings back one document; --restore --batch the rest", async () => {
  const one = run(["--restore", "--apply", "--document-id", String(alpha)]);
  assert.equal(one.status, 0, one.stderr);
  assert.equal(archivedAt(alpha), null);
  assert.ok(archivedAt(beta), "only the named document is restored");
  assert.ok((await retrievedIds(3)).has(alpha));

  const batch = run(["--restore", "--apply", "--batch", "track1"]);
  assert.equal(batch.status, 0, batch.stderr);
  assert.match(batch.stdout, /Restored: 1 document/);
  assert.match(batch.stdout, /chunks unchanged since archiving: 1 of 1/i);
  assert.equal(archivedAt(beta), null);
});

test("argument errors are refused before anything opens", () => {
  assert.equal(run(["--archive", "--apply", "--plan", planFile]).status, 1, "archive needs --reason");
  assert.equal(run(["--archive", "--restore", "--document-id", "1"]).status, 1);
  assert.equal(run(["--archive", "--reason", "x"]).status, 1, "needs ids, a plan, or a batch");
  assert.equal(run(["--restore", "--batch", "a b"]).status, 1);
});

test("a backup taken while documents are archived restores their archive state and audit log", async (t) => {
  const { createBackupArchive, restoreBackup } = await import("../src/services/backupService.js");
  const { resolveTarExecutable } = await import("../src/services/tarExecutable.js");
  try {
    if (spawnSync(resolveTarExecutable(), ["--version"], { stdio: "ignore" }).status !== 0) throw new Error("no tar");
  } catch {
    t.skip("no usable tar executable on this machine");
    return;
  }
  const archived = run(["--archive", "--apply", "--document-id", String(beta), "--batch", "before-backup", "--reason", "NUMMI"]);
  assert.equal(archived.status, 0, archived.stderr);

  const outFile = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ databaseFile: config.databaseFile, uploadsDir: process.env.UPLOADS_DIR, outFile, db });
  const target = { databaseFile: path.join(tempRoot, "restored", "data", "restored.db"), uploadsDir: path.join(tempRoot, "restored", "uploads") };
  fs.mkdirSync(path.dirname(target.databaseFile), { recursive: true });
  await restoreBackup({ archivePath: outFile, ...target, keepSnapshot: false });

  const restored = new DatabaseSync(target.databaseFile, { readOnly: true });
  try {
    const row = restored.prepare("SELECT archived_at, archived_reason, archive_batch FROM documents WHERE id = ?").get(beta);
    assert.ok(row.archived_at);
    assert.equal(row.archived_reason, "NUMMI");
    assert.equal(row.archive_batch, "before-backup");
    assert.equal(restored.prepare("SELECT archived_at FROM documents WHERE id = ?").get(gamma).archived_at, null);
    const log = restored.prepare("SELECT COUNT(*) c FROM document_archive_log").get().c;
    assert.equal(log, db.prepare("SELECT COUNT(*) c FROM document_archive_log").get().c);
    assert.equal(
      restored.prepare("SELECT COUNT(*) c FROM document_chunks WHERE document_id = ? AND embedding IS NOT NULL").get(beta).c,
      1,
      "the archived document's chunks and embeddings are in the backup"
    );
  } finally {
    restored.close();
  }
  assert.ok(fs.existsSync(path.join(target.uploadsDir, "betaplant.pdf")), "its PDF is in the backup");
  run(["--restore", "--apply", "--document-id", String(beta)]);
});

test("upgrading a pre-009 database keeps every chunk and embedding and leaves every document active", () => {
  const legacy = path.join(tempRoot, "upgrade.db");
  db.exec(`VACUUM INTO '${legacy.replace(/'/g, "''")}'`);
  const copy = new DatabaseSync(legacy);
  copy.exec("DROP TABLE document_archive_log");
  for (const column of ["archived_at", "archived_reason", "archive_batch"]) copy.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  copy.prepare("DELETE FROM schema_migrations WHERE name = '009_document_archive' OR name LIKE '010_%'").run();
  const chunksBefore = copy.prepare("SELECT id, chunk_text, embedding, embedding_version FROM document_chunks ORDER BY id").all();
  copy.close();

  // Even an --apply with nothing to change is refused on a database that is
  // not upgraded: it must not report a successful no-op, and it writes nothing.
  const before = fs.readFileSync(legacy);
  const noop = run(["--restore", "--apply", "--document-id", String(gamma)], legacy);
  assert.equal(noop.status, 1);
  assert.match(noop.stdout, /not upgraded/);
  assert.doesNotMatch(noop.stdout, /nothing to change/);
  assert.ok(fs.readFileSync(legacy).equals(before));

  // The command never upgrades: it refuses, writing nothing. Starting the app
  // upgrades; then the change and its Undo put every document back to active.
  const refused = run(["--archive", "--apply", "--document-id", String(gamma), "--reason", "upgrade check"], legacy);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /start the app once against it/);
  assert.ok(fs.readFileSync(legacy).equals(before));

  startApp(legacy);
  const result = run(["--archive", "--apply", "--document-id", String(gamma), "--reason", "upgrade check"], legacy);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /APPLIED/);
  const undo = run(result.stdout.match(/^Undo: npm run library:archive -- (.+)$/m)[1].trim().split(/\s+/), legacy);
  assert.equal(undo.status, 0, undo.stderr);

  const upgraded = new DatabaseSync(legacy, { readOnly: true });
  try {
    assert.equal(upgraded.prepare("SELECT COUNT(*) c FROM schema_migrations WHERE name = '009_document_archive'").get().c, 1);
    assert.equal(upgraded.prepare("SELECT COUNT(*) c FROM documents WHERE archived_at IS NOT NULL").get().c, 0);
    const chunksAfter = upgraded.prepare("SELECT id, chunk_text, embedding, embedding_version FROM document_chunks ORDER BY id").all();
    assert.equal(chunksAfter.length, chunksBefore.length);
    for (let index = 0; index < chunksBefore.length; index += 1) {
      assert.equal(chunksAfter[index].chunk_text, chunksBefore[index].chunk_text);
      assert.ok(Buffer.from(chunksAfter[index].embedding).equals(Buffer.from(chunksBefore[index].embedding)));
    }
  } finally {
    upgraded.close();
  }
});
