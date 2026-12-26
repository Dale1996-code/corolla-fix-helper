import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { createAppDatabase } from "./fixtures/appDatabase.js";

import { extractTarGz, writeTarGz } from "../src/services/backupArchive.js";
import {
  BackupValidationError,
  createBackupArchive,
  extractBackupArchive,
  prepareBackup,
  runDatabaseStartupCheck,
  verifyBackupArchive,
} from "../src/services/backupService.js";

// "Verified" in Settings means an archive was unpacked into a scratch folder,
// the database inside passed the same checks a real restore runs before it
// touches anything, and every file matched the SHA-256 list the backup wrote
// into its manifest. These tests pin that a bad archive is never called
// verified and that the check leaves nothing behind and touches no live data.

let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-backup-verify-"));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function seedInstall({ withRequiredTables = true } = {}) {
  const databaseFile = path.join(tempRoot, "install", "data", "app.db");
  const uploadsDir = path.join(tempRoot, "install", "uploads");
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, "brake-guide.pdf"), "%PDF-1.4 brake guide");
  fs.writeFileSync(path.join(uploadsDir, "❗️TSB-wiring.pdf"), "%PDF-1.4 bulletin");

  if (withRequiredTables) {
    createAppDatabase(databaseFile);
  } else {
    const db = new DatabaseSync(databaseFile);
    db.exec("CREATE TABLE unrelated (id INTEGER PRIMARY KEY);");
    db.close();
  }

  return { databaseFile, uploadsDir };
}

async function makeBackup(install, name = "good.tar.gz") {
  const archivePath = path.join(tempRoot, name);
  await createBackupArchive({ ...install, outFile: archivePath });
  return archivePath;
}

function treeEntries(rootDir) {
  const directories = [];
  const files = [];

  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        directories.push({ name, kind: "directory" });
        walk(path.join(dir, entry.name), name);
      } else {
        files.push({ name, kind: "file", sourcePath: path.join(dir, entry.name) });
      }
    }
  };

  walk(rootDir, "");
  return [...directories, ...files];
}

// Unpack a real backup, change it on disk, and pack it again with its ORIGINAL
// manifest: the way a damaged copy or a tampered archive would look.
async function repack(archivePath, mutate) {
  const dir = path.join(tempRoot, `repack-${path.basename(archivePath)}`);
  fs.mkdirSync(dir);
  await extractTarGz({ archivePath, destDir: dir });
  mutate(dir);
  const out = path.join(tempRoot, `changed-${path.basename(archivePath)}`);
  await writeTarGz({ entries: treeEntries(dir), output: fs.createWriteStream(out, { flags: "wx" }) });
  return out;
}

test("an archive made by the real backup passes verification and says every file was checked", async () => {
  const install = seedInstall();
  const archivePath = await makeBackup(install);

  const result = await verifyBackupArchive({ archivePath });

  assert.equal(result.manifest.app, "corolla-fix-helper");
  assert.equal(result.manifest.databaseFilename, "app.db");
  assert.equal(result.inventory.state, "verified");
  assert.equal(result.inventory.files, 3, "the database and both PDFs");
});

test("a file that is not a real archive fails verification", async () => {
  const archivePath = path.join(tempRoot, "garbage.tar.gz");
  fs.writeFileSync(archivePath, "this was never a tar file");

  await assert.rejects(verifyBackupArchive({ archivePath }), Error);
});

test("an archive whose database is not this app's database fails verification", async () => {
  const install = seedInstall({ withRequiredTables: false });
  const archivePath = await makeBackup(install, "wrong-database.tar.gz");

  await assert.rejects(
    verifyBackupArchive({ archivePath }),
    (error) => error instanceof BackupValidationError && /missing required tables/.test(error.message)
  );
});

test("a PDF whose bytes changed after the backup was made fails verification", async () => {
  const archivePath = await makeBackup(seedInstall());
  const changed = await repack(archivePath, (dir) => {
    fs.writeFileSync(path.join(dir, "uploads", "brake-guide.pdf"), "%PDF-1.4 brake guide, altered");
  });

  await assert.rejects(
    verifyBackupArchive({ archivePath: changed }),
    (error) => error instanceof BackupValidationError && /brake-guide\.pdf.*does not match/i.test(error.message)
  );
});

test("a PDF missing from the archive fails verification by name", async () => {
  const archivePath = await makeBackup(seedInstall());
  const changed = await repack(archivePath, (dir) => {
    fs.rmSync(path.join(dir, "uploads", "❗️TSB-wiring.pdf"));
  });

  await assert.rejects(
    verifyBackupArchive({ archivePath: changed }),
    (error) => error instanceof BackupValidationError && /missing/i.test(error.message) && error.message.includes("TSB-wiring.pdf")
  );
});

test("a file the manifest does not list fails verification", async () => {
  const archivePath = await makeBackup(seedInstall());
  const changed = await repack(archivePath, (dir) => {
    fs.writeFileSync(path.join(dir, "uploads", "smuggled.pdf"), "%PDF-1.4 not from the library");
  });

  await assert.rejects(
    verifyBackupArchive({ archivePath: changed }),
    (error) => error instanceof BackupValidationError && /smuggled\.pdf.*not listed/i.test(error.message)
  );
});

test("an older archive without a file list still verifies, and says its files were not checked one by one", async () => {
  const install = seedInstall();
  const archivePath = await makeBackup(install);
  // Exactly what the two older exporters wrote: the command line's manifest
  // had only these four keys, and the Settings download had no manifest.
  const olderCli = await repack(archivePath, (dir) => {
    const manifestPath = path.join(dir, "manifest.json");
    const { formatVersion, app, createdAt, databaseFilename } = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    fs.writeFileSync(manifestPath, JSON.stringify({ formatVersion, app, createdAt, databaseFilename }));
  });
  const cliResult = await verifyBackupArchive({ archivePath: olderCli });

  assert.equal(cliResult.inventory.state, "not_listed");
  assert.equal(cliResult.inventory.files, 3);

  const settingsArchive = await makeBackup(install, "settings.tar.gz");
  const olderSettings = await repack(settingsArchive, (dir) => fs.rmSync(path.join(dir, "manifest.json")));
  const settingsResult = await verifyBackupArchive({ archivePath: olderSettings });

  assert.equal(settingsResult.manifest, null);
  assert.equal(settingsResult.inventory.state, "not_listed");
  assert.equal(settingsResult.inventory.files, 3);
});

test("a missing archive fails verification instead of passing on nothing", async () => {
  await assert.rejects(
    verifyBackupArchive({ archivePath: path.join(tempRoot, "does-not-exist.tar.gz") }),
    /not found/i
  );
});

test("the scratch folder is removed whether verification passes or fails", async () => {
  const good = await makeBackup(seedInstall());
  const bad = await repack(good, (dir) => fs.rmSync(path.join(dir, "database"), { recursive: true }));
  const scratchFolders = [];
  const spy = async (archivePath, scratch) => {
    scratchFolders.push(scratch);
    await extractBackupArchive(archivePath, scratch);
  };

  await verifyBackupArchive({ archivePath: good, extractArchive: spy });
  await assert.rejects(verifyBackupArchive({ archivePath: bad, extractArchive: spy }), BackupValidationError);

  assert.equal(scratchFolders.length, 2);
  for (const scratch of scratchFolders) {
    assert.equal(fs.existsSync(scratch), false, `${scratch} should be gone`);
  }
});

test("a database folder holding a write-ahead log is refused, because restore would install the database without it", async () => {
  const install = seedInstall();
  const archivePath = await makeBackup(install);

  // A hand-packed recovery copy taken from an unclean stop: the newest
  // committed rows live only in app.db-wal. Validation would read them, but
  // restore installs only the .db, so they would be silently lost.
  const live = path.join(tempRoot, "unclean", "app.db");
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.copyFileSync(install.databaseFile, live);
  const writer = new DatabaseSync(live);
  writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
  writer.exec("INSERT INTO notes (vehicle_id, content) VALUES (1, 'a'), (1, 'b'), (1, 'c');");
  const copied = path.join(tempRoot, "unclean-copy");
  fs.mkdirSync(copied);
  fs.copyFileSync(live, path.join(copied, "app.db"));
  fs.copyFileSync(`${live}-wal`, path.join(copied, "app.db-wal"));
  writer.close();

  // Precondition: the rows really exist only with the log beside the file.
  const withLog = new DatabaseSync(path.join(copied, "app.db"), { readOnly: true });
  assert.equal(withLog.prepare("SELECT COUNT(*) AS n FROM notes").get().n, 3);
  withLog.close();
  fs.rmSync(path.join(copied, "app.db-shm"), { force: true });

  const changed = await repack(archivePath, (dir) => {
    fs.copyFileSync(path.join(copied, "app.db"), path.join(dir, "database", "app.db"));
    fs.copyFileSync(path.join(copied, "app.db-wal"), path.join(dir, "database", "app.db-wal"));
    const manifestPath = path.join(dir, "manifest.json");
    const older = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    delete older.files;
    delete older.documentsWithoutFile;
    fs.writeFileSync(manifestPath, JSON.stringify(older));
  });

  await assert.rejects(
    verifyBackupArchive({ archivePath: changed }),
    (error) => error instanceof BackupValidationError && /app\.db-wal/.test(error.message) && /exactly one/.test(error.message)
  );
});

test("a file list that is present but not a list is refused instead of being read as an older backup", async () => {
  const install = seedInstall();
  const archivePath = await makeBackup(install);
  const variants = [
    ["files is null", (manifest) => { manifest.files = null; }],
    ["files is an object", (manifest) => { manifest.files = {}; }],
    ["files is a string", (manifest) => { manifest.files = "all of them"; }],
    // Only this app's newer manifests carry documentsWithoutFile, and they
    // always carry the file list beside it.
    ["files removed from a newer manifest", (manifest) => { delete manifest.files; }],
  ];

  for (const [label, change] of variants) {
    const changed = await repack(archivePath, (dir) => {
      const manifestPath = path.join(dir, "manifest.json");
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      change(manifest);
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    });

    await assert.rejects(
      verifyBackupArchive({ archivePath: changed }),
      /malformed file list/,
      label
    );
    fs.rmSync(changed);
    fs.rmSync(path.join(tempRoot, `repack-${path.basename(archivePath)}`), { recursive: true });
  }
});

test("a manifest that is valid JSON but not an object is refused instead of being read as an older backup", async () => {
  const install = seedInstall();
  const archivePath = await makeBackup(install);

  for (const body of ["null", "[]", '"broken"', "42", "true"]) {
    const changed = await repack(archivePath, (dir) => {
      fs.writeFileSync(path.join(dir, "manifest.json"), body);
    });

    await assert.rejects(
      verifyBackupArchive({ archivePath: changed }),
      (error) => error instanceof BackupValidationError && /manifest\.json is not a JSON object/.test(error.message),
      body
    );
    fs.rmSync(changed);
    fs.rmSync(path.join(tempRoot, `repack-${path.basename(archivePath)}`), { recursive: true });
  }
});

test("an implausibly large manifest is refused before it is parsed", async () => {
  const install = seedInstall();
  const archivePath = await makeBackup(install);
  const changed = await repack(archivePath, (dir) => {
    // Valid JSON, 33 MB of it: compresses to almost nothing.
    fs.writeFileSync(path.join(dir, "manifest.json"), `{"formatVersion": 1${" ".repeat(33 * 1024 * 1024)}}`);
  });

  await assert.rejects(verifyBackupArchive({ archivePath: changed }), /manifest\.json is implausibly large/);
});

test("a backup whose database this version of the app cannot start on is refused, and says why", async () => {
  const install = seedInstall();
  // Three bare tables pass the old table-name check, but the app's own
  // startup steps fail on them: migration 003 indexes documents.created_at.
  fs.rmSync(install.databaseFile);
  const bare = new DatabaseSync(install.databaseFile);
  bare.exec(`CREATE TABLE documents (id INTEGER PRIMARY KEY);
             CREATE TABLE symptoms (id INTEGER PRIMARY KEY);
             CREATE TABLE procedures (id INTEGER PRIMARY KEY);`);
  bare.close();
  const archivePath = await makeBackup(install);

  await assert.rejects(verifyBackupArchive({ archivePath }), (error) => {
    assert.equal(error.name, "BackupValidationError");
    assert.match(error.message, /cannot be opened by this version of the app/);
    assert.match(error.message, /created_at/);
    return true;
  });
});

test("the startup check reports its own error, not a line the runtime prints after it", () => {
  // Node 22 prints its sqlite ExperimentalWarning after the check's error;
  // a dependency's deprecation warning would do the same. A preload stands in
  // for both, on any Node version.
  const dir = fs.mkdtempSync(path.join(tempRoot, "noise-"));
  const databaseFile = path.join(dir, "bare.db");
  const bare = new DatabaseSync(databaseFile);
  bare.exec(`CREATE TABLE documents (id INTEGER PRIMARY KEY);
             CREATE TABLE symptoms (id INTEGER PRIMARY KEY);
             CREATE TABLE procedures (id INTEGER PRIMARY KEY);`);
  bare.close();
  const preload = path.join(dir, "trailing-noise.cjs");
  fs.writeFileSync(preload, 'process.on("exit", () => process.stderr.write("(a runtime warning printed last)\\n"));\n');
  const saved = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require "${preload.split(path.sep).join("/")}"`;

  try {
    assert.throws(() => runDatabaseStartupCheck(databaseFile), (error) => {
      assert.match(error.message, /created_at/);
      assert.doesNotMatch(error.message, /runtime warning/);
      return true;
    });
  } finally {
    if (saved === undefined) {
      delete process.env.NODE_OPTIONS;
    } else {
      process.env.NODE_OPTIONS = saved;
    }
  }
});

test("a backup whose file list would be larger than a restore accepts is refused before anything is written", () => {
  const install = seedInstall();

  assert.throws(() => prepareBackup({ ...install, maxManifestBytes: 300 }), /file list .* larger than/);
});

test("a document whose stored name differs from its file only in letter case counts as having its PDF where the file system ignores case", () => {
  const install = seedInstall();
  const db = new DatabaseSync(install.databaseFile);
  // The upload on disk is "brake-guide.pdf"; the row names "Brake-Guide.pdf".
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, system, document_type)
       VALUES (1, 'Brake guide', 'Brake-Guide.pdf', 'Brake-Guide.pdf', 'brakes', 'manual')`
    )
    .run();
  db.close();
  const id = Number(lastInsertRowid);
  // On Windows and macOS the app opens it; on a case-sensitive Linux file system it does not.
  const appFindsIt = fs.existsSync(path.join(install.uploadsDir, "Brake-Guide.pdf"));
  const prepared = prepareBackup(install);

  try {
    assert.equal(prepared.documentsWithoutFile.includes(id), !appFindsIt);
  } finally {
    prepared.cleanup();
  }
});

test("the startup check runs with the app's own demo-seeding setting, so it covers the startup the app will run", async () => {
  const install = seedInstall();
  // Only the demo seed reads documents.original_filename at startup.
  const db = new DatabaseSync(install.databaseFile);
  db.exec("ALTER TABLE documents DROP COLUMN original_filename");
  db.close();
  const archivePath = await makeBackup(install);
  const previous = process.env.SEED_DEMO;

  try {
    process.env.SEED_DEMO = "0";
    await verifyBackupArchive({ archivePath });

    process.env.SEED_DEMO = "1";
    await assert.rejects(
      verifyBackupArchive({ archivePath }),
      (error) => error instanceof BackupValidationError && /original_filename/.test(error.message)
    );
  } finally {
    if (previous === undefined) {
      delete process.env.SEED_DEMO;
    } else {
      process.env.SEED_DEMO = previous;
    }
  }
});

test("the startup check removes its database copy, and a copy it cannot remove neither fails a good database nor hides the real reason", () => {
  const install = seedInstall();
  const bare = path.join(tempRoot, "bare.db");
  const bareDb = new DatabaseSync(bare);
  bareDb.exec("CREATE TABLE documents (id INTEGER PRIMARY KEY);");
  bareDb.close();
  const tempDir = path.join(tempRoot, "startup-temp");
  fs.mkdirSync(tempDir);

  runDatabaseStartupCheck(install.databaseFile, { tempDir });
  assert.deepEqual(fs.readdirSync(tempDir), [], "removed after a pass");
  assert.throws(() => runDatabaseStartupCheck(bare, { tempDir }), /cannot be opened by this version of the app/);
  assert.deepEqual(fs.readdirSync(tempDir), [], "removed after a failure");

  // Windows can hold the copy open for a moment after the check exits.
  const locked = {
    ...fs,
    rmSync: () => {
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    },
  };
  runDatabaseStartupCheck(install.databaseFile, { tempDir, fs: locked });
  assert.throws(() => runDatabaseStartupCheck(bare, { tempDir, fs: locked }), /cannot be opened by this version of the app/);
  // Both copies really were made in tempDir and left for the system to clear.
  assert.equal(fs.readdirSync(tempDir).length, 2);
});

test("a folder with a document's PDF name is not its PDF, in the backup or when the backup is checked", async () => {
  const install = seedInstall();
  fs.mkdirSync(path.join(install.uploadsDir, "ghost.pdf"));
  fs.writeFileSync(path.join(install.uploadsDir, "ghost.pdf", "inside.txt"), "not a PDF");
  const db = new DatabaseSync(install.databaseFile);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, system, document_type)
       VALUES (1, 'Ghost', 'ghost.pdf', 'ghost.pdf', 'brakes', 'manual')`
    )
    .run();
  db.close();
  const id = Number(lastInsertRowid);

  const prepared = prepareBackup(install);

  try {
    assert.ok(prepared.documentsWithoutFile.includes(id), "the backup reports it missing");
  } finally {
    prepared.cleanup();
  }

  const checked = await verifyBackupArchive({ archivePath: await makeBackup(install) });
  assert.ok(checked.documentsWithoutFile.includes(id), "the test restore reports it missing");
});
