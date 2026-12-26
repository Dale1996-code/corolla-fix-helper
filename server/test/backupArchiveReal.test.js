import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { createAppDatabase } from "./fixtures/appDatabase.js";

import { extractTarGz, writeTarGz } from "../src/services/backupArchive.js";
import { spawnSync } from "node:child_process";
import {
  RESTORE_OUTCOMES,
  RestoreError,
  createBackupArchive,
  extractBackupArchive,
  restoreBackup,
} from "../src/services/backupService.js";

// Every restore test in backupService.test.js injects a directory-copy
// extractor. This suite drives the production archive path end to end, with
// no injection: createBackupArchive writes a real .tar.gz and restoreBackup
// unpacks, verifies, and swaps it in. The names are the ones that crashed the
// system tar the backup used to depend on (Windows tar.exe exits 3221225477 on
// "❗️"), plus the em dash that broke PDF downloads.

let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-backup-real-"));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const UPLOADS = {
  "brake-guide.pdf": Buffer.from("%PDF-1.4\n% brake guide\n%%EOF\n"),
  "❗️TSB-Engine-Control-1776249517837-ab12cd.pdf": Buffer.from("%PDF-1.4 bulletin one"),
  "❗️TSB-Fuel-1776249517840-ef34gh.pdf": Buffer.from("%PDF-1.4 bulletin two"),
  "Fuel-System-—-Wiring-1776249517900-ij56kl.pdf": Buffer.from("%PDF-1.4 em dash"),
  [`${"Long-ALLDATA-Title-".repeat(11)}1776249517837-xy.pdf`]: Buffer.from("%PDF-1.4 long name"),
  [path.join("attachments", "images", "caliper.png")]: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
};

function seedInstall({ databaseFile, uploadsDir, notes, files, documents = [] }) {
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });

  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(uploadsDir, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }

  createAppDatabase(databaseFile);
  const db = new DatabaseSync(databaseFile);
  db.exec("PRAGMA journal_mode = WAL;");

  for (const note of notes) {
    db.prepare("INSERT INTO notes (vehicle_id, content) VALUES (1, ?)").run(note);
  }

  for (const [id, storedFilename, archivedAt = null] of documents) {
    db.prepare(
      `INSERT INTO documents (id, vehicle_id, title, original_filename, stored_filename, system, document_type, archived_at)
       VALUES (?, 1, ?, ?, ?, 'brakes', 'manual', ?)`
    ).run(id, `Document ${id}`, storedFilename, storedFilename, archivedAt);
  }

  db.close();
}

function readRows(databaseFile, sql) {
  const db = new DatabaseSync(databaseFile, { readOnly: true });

  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function install(name) {
  return {
    databaseFile: path.join(tempRoot, name, "data", "app.db"),
    uploadsDir: path.join(tempRoot, name, "uploads"),
  };
}

function seedLive() {
  const live = install("live");
  seedInstall({
    ...live,
    notes: ["a note that only exists before the restore"],
    files: { "live-only.pdf": Buffer.from("%PDF-1.4 live only") },
  });
  return live;
}

const pdfNames = Object.keys(UPLOADS).filter((name) => name.endsWith(".pdf"));

test("a real backup restores every PDF byte for byte, including the names that crashed Windows tar", async () => {
  const backedUp = install("backed-up");
  seedInstall({
    ...backedUp,
    notes: ["torque caliper bolts", "bleed the rear brakes"],
    files: UPLOADS,
    documents: pdfNames.map((name, index) => [index + 1, name, index === 1 ? "2026-12-02T08:15:12.143Z" : null]),
  });

  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();

  const result = await restoreBackup({ archivePath, ...live });

  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes ORDER BY id").map((row) => row.content),
    ["torque caliper bolts", "bleed the rear brakes"]
  );
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT id, archived_at FROM documents WHERE archived_at IS NOT NULL").map((row) => row.id),
    [2],
    "a document's archived state survives the round trip"
  );

  for (const [relativePath, bytes] of Object.entries(UPLOADS)) {
    assert.ok(fs.readFileSync(path.join(live.uploadsDir, relativePath)).equals(bytes), relativePath);
  }

  assert.ok(!fs.existsSync(path.join(live.uploadsDir, "live-only.pdf")));
  assert.equal(result.inventory.state, "verified");
  assert.equal(result.inventory.files, Object.keys(UPLOADS).length + 1, "every upload plus the database");
  assert.deepEqual(result.documentsWithoutFile, []);
});

test("the manifest lists every file with its size and SHA-256", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: [], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  const { manifest } = await createBackupArchive({ ...backedUp, outFile: archivePath });

  const listed = new Map(manifest.files.map((file) => [file.path, file]));
  assert.deepEqual(
    [...listed.keys()].sort(),
    ["database/app.db", ...Object.keys(UPLOADS).map((name) => `uploads/${name.split(path.sep).join("/")}`)].sort()
  );

  const extracted = await extractTarGz({ archivePath, destDir: fs.mkdtempSync(path.join(tempRoot, "x-")) });

  for (const [name, file] of extracted.files) {
    if (name === "manifest.json") {
      continue;
    }

    assert.deepEqual({ bytes: listed.get(name).bytes, sha256: listed.get(name).sha256 }, file, name);
  }
});

test("a restore names the documents whose PDF the backup does not hold, and still completes", async () => {
  const backedUp = install("backed-up");
  seedInstall({
    ...backedUp,
    notes: [],
    files: { "present.pdf": Buffer.from("%PDF-1.4 here") },
    documents: [
      [1, "the-demo-file-that-was-lost.pdf"],
      [2, "present.pdf"],
    ],
  });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  const { manifest } = await createBackupArchive({ ...backedUp, outFile: archivePath });
  assert.deepEqual(manifest.documentsWithoutFile, [1], "the backup records it too");

  const result = await restoreBackup({ archivePath, ...seedLive() });

  assert.deepEqual(result.documentsWithoutFile, [1]);
});

test("a restore refuses an archive whose PDF no longer matches its manifest, and changes nothing", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });

  // Unpack, damage one PDF, and pack it again under the original manifest.
  const dir = fs.mkdtempSync(path.join(tempRoot, "tamper-"));
  await extractTarGz({ archivePath, destDir: dir });
  const target = path.join(dir, "uploads", pdfNames[1]);
  fs.writeFileSync(target, "%PDF-1.4 damaged");
  const entries = [];
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      entries.push(entry.isDirectory() ? { name, kind: "directory" } : { name, kind: "file", sourcePath: path.join(folder, entry.name) });

      if (entry.isDirectory()) {
        walk(path.join(folder, entry.name), name);
      }
    }
  };
  walk(dir, "");
  const tampered = path.join(tempRoot, "tampered.tar.gz");
  await writeTarGz({ entries, output: fs.createWriteStream(tampered, { flags: "wx" }) });

  const live = seedLive();
  const before = fs.readdirSync(path.dirname(live.databaseFile)).sort();

  await assert.rejects(restoreBackup({ archivePath: tampered, ...live }), (error) => {
    assert.ok(error instanceof RestoreError);
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /does not match/);
    return true;
  });

  // Listed before reading the rows: opening a WAL database creates its -wal and -shm.
  assert.deepEqual(fs.readdirSync(path.dirname(live.databaseFile)).sort(), before, "no staged or pre-restore leftovers");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes").map((row) => row.content),
    ["a note that only exists before the restore"]
  );
});

test("a restore refuses to start unpacking when the temp drive has no room, and changes nothing", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();

  await assert.rejects(restoreBackup({ archivePath, ...live, freeBytes: () => 1024 }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /not enough free disk space/i);
    return true;
  });

  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("a restore refuses to stage the backup when the data drive has no room for it, and changes nothing", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  const liveRoot = path.join(tempRoot, "live");
  const before = fs.readdirSync(liveRoot).sort();

  await assert.rejects(
    restoreBackup({
      archivePath,
      ...live,
      freeBytes: (dir) => (path.resolve(dir).startsWith(path.resolve(liveRoot)) ? 1024 : Number.MAX_SAFE_INTEGER),
    }),
    (error) => {
      assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
      assert.match(error.message, /not enough free disk space/i);
      assert.match(error.message, /MB/);
      return true;
    }
  );

  assert.deepEqual(fs.readdirSync(liveRoot).sort(), before, "nothing staged beside the live data");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("an archive that fails partway through is removed, so no half-written backup is left behind", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: { ...UPLOADS, "vanish.pdf": Buffer.from("%PDF-1.4 gone") } });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  let outputExisted = false;
  // The PDF was listed, then disappeared before the writer reached it: the
  // archive file is already open by then.
  const vanishing = {
    ...fs,
    promises: {
      ...fs.promises,
      open: async (target, flags) => {
        if (String(target).endsWith("vanish.pdf")) {
          outputExisted = fs.existsSync(archivePath);
          throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
        }

        return fs.promises.open(target, flags);
      },
    },
  };

  await assert.rejects(createBackupArchive({ ...backedUp, outFile: archivePath, fs: vanishing }), /vanish\.pdf/);

  assert.ok(outputExisted, "the failure came after the archive file was created");
  assert.equal(fs.existsSync(archivePath), false, "and that file was removed");
});

test("a restore needs room for the database copy on the database's drive and for the uploads copy on theirs, not the whole backup on each", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: { ...UPLOADS, "large.pdf": Buffer.alloc(4 * 1024 * 1024, 1) } });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  const { manifest } = await createBackupArchive({ ...backedUp, outFile: archivePath });
  const databaseBytes = manifest.files.find((file) => file.path.startsWith("database/")).bytes;
  const live = seedLive();
  const dataDir = path.resolve(path.dirname(live.databaseFile));
  const onDataDrive = (dir) => path.resolve(dir) === dataDir;
  // The database's drive has room for the database copy and little more:
  // less than the whole backup.
  const reserve = 64 * 1024 * 1024;

  const result = await restoreBackup({
    archivePath,
    ...live,
    freeBytes: (dir) => (onDataDrive(dir) ? reserve + databaseBytes + 1024 : Number.MAX_SAFE_INTEGER),
    drive: (dir) => (onDataDrive(dir) ? "A:" : "B:"),
  });

  assert.equal(result.inventory.state, "verified");
  assert.ok(fs.existsSync(path.join(live.uploadsDir, "large.pdf")));
});

test("a restore refuses a database the app could not start on, and changes nothing", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: [], files: UPLOADS });
  fs.rmSync(backedUp.databaseFile);
  const bare = new DatabaseSync(backedUp.databaseFile);
  bare.exec(`CREATE TABLE documents (id INTEGER PRIMARY KEY);
             CREATE TABLE symptoms (id INTEGER PRIMARY KEY);
             CREATE TABLE procedures (id INTEGER PRIMARY KEY);`);
  bare.close();
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  const before = readRows(live.databaseFile, "SELECT content FROM notes ORDER BY id");

  await assert.rejects(restoreBackup({ archivePath, ...live }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /cannot be opened by this version of the app/);
    return true;
  });

  assert.deepEqual(readRows(live.databaseFile, "SELECT content FROM notes ORDER BY id"), before);
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("an archive that fails partway and cannot then be removed keeps the original reason, and names the leftover", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: { ...UPLOADS, "vanish.pdf": Buffer.from("%PDF-1.4 gone") } });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  const failing = {
    ...fs,
    rmSync: (target, options) => {
      if (path.resolve(String(target)) === archivePath) {
        throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      }

      return fs.rmSync(target, options);
    },
    promises: {
      ...fs.promises,
      open: async (target, flags) => {
        if (String(target).endsWith("vanish.pdf")) {
          throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
        }

        return fs.promises.open(target, flags);
      },
    },
  };

  await assert.rejects(createBackupArchive({ ...backedUp, outFile: archivePath, fs: failing }), (error) => {
    assert.match(error.message, /vanish\.pdf/, "the original reason is kept");
    assert.match(error.message, /could not be removed/);
    assert.ok(error.message.includes(archivePath), "the leftover is named");
    return true;
  });
  assert.ok(fs.existsSync(archivePath), "precondition: the removal really failed");
});

test("a backup made before the soft archive existed (migration 009) passes the startup check and restores as it was", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from an older version"], files: UPLOADS });
  // Take the database back to what an older version wrote: no archive
  // columns, no archive log, and no record of migrations 009 and 010.
  const db = new DatabaseSync(backedUp.databaseFile);
  db.exec(`
    DROP INDEX IF EXISTS idx_document_archive_log_document;
    DROP TABLE document_archive_log;
    ALTER TABLE documents DROP COLUMN archived_at;
    ALTER TABLE documents DROP COLUMN archived_reason;
    ALTER TABLE documents DROP COLUMN archive_batch;
    DELETE FROM schema_migrations WHERE name >= '009';
  `);
  db.close();
  const archivePath = path.join(tempRoot, "older.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();

  const result = await restoreBackup({ archivePath, ...live });

  assert.equal(result.inventory.state, "verified");
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes ORDER BY id").map((row) => row.content),
    ["from an older version"]
  );
  // The restored file is the backup's, unchanged; the app upgrades it when it starts.
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT name FROM schema_migrations WHERE name >= '009'"),
    []
  );
});

// An fs whose first look at the staged uploads folder (the start of the
// re-check, once staging has finished) first lets "another program" act on it.
function afterStaging(live, meddle) {
  let done = false;
  let copied = false;
  const staged = (target) => path.basename(String(target)).startsWith(`${path.basename(live.uploadsDir)}.restore-`);
  const intoStaged = (destination) => String(destination).split(/[\\/]/).slice(0, -1).some((part) => staged(part));
  return {
    ...fs,
    cpSync: (source, destination, options) => {
      fs.cpSync(source, destination, options);
      copied ||= intoStaged(destination);
    },
    copyFileSync: (source, destination, mode) => {
      fs.copyFileSync(source, destination, mode);
      copied ||= intoStaged(destination);
    },
    lstatSync: (target, options) => {
      if (copied && !done && staged(target)) {
        done = true;
        meddle(String(target));
      }

      return fs.lstatSync(target, options);
    },
  };
}

test("a staged copy changed by another program before the swap is caught, and nothing live changes", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  const before = fs.readdirSync(path.dirname(live.databaseFile)).sort();
  // A sync client rewrites a PDF in the staged copy right after it is made.
  const meddling = afterStaging(live, (staged) => {
    const name = fs.readdirSync(staged).find((entry) => entry.endsWith(".pdf"));
    fs.writeFileSync(path.join(staged, name), "%PDF-1.4 changed by another program");
  });

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: meddling }), (error) => {
    assert.ok(error instanceof RestoreError);
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /changed while the restore ran/);
    return true;
  });

  assert.deepEqual(fs.readdirSync(path.dirname(live.databaseFile)).sort(), before, "no staged or pre-restore leftovers");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes").map((row) => row.content),
    ["a note that only exists before the restore"]
  );
});

test("a second restore of the same install while one is running is refused, and the first completes", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let resume;
  const paused = new Promise((resolve) => {
    resume = resolve;
  });
  let started;
  const extracting = new Promise((resolve) => {
    started = resolve;
  });
  // The first restore stops while unpacking, holding its place.
  const first = restoreBackup({
    archivePath,
    ...live,
    extractArchive: async (archive, destDir) => {
      started();
      await paused;
      return extractBackupArchive(archive, destDir);
    },
  });
  await extracting;

  await assert.rejects(restoreBackup({ archivePath, ...live }), (error) => {
    assert.ok(error instanceof RestoreError);
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /Another restore is running/);
    return true;
  });

  resume();
  const result = await first;
  assert.equal(result.inventory.state, "verified");
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes").map((row) => row.content),
    ["from the backup"]
  );
  assert.deepEqual(
    fs.readdirSync(path.dirname(live.databaseFile)).filter((name) => name.includes("restore-lock")),
    [],
    "the lock is gone once the restore ends"
  );
});

test("a restore lock left by a restore that stopped is never removed by another restore; the error says what happened", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  const lock = `${live.databaseFile}.restore-lock`;
  // A process that has already exited, as after a crash or a power cut. Taking
  // its lock over automatically races another restore doing the same, and the
  // data that restore left needs a look first.
  const gone = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  const held = JSON.stringify({ pid: gone.pid, startedAt: "2026-12-01T00:00:00.000Z" });
  fs.writeFileSync(lock, held);

  await assert.rejects(restoreBackup({ archivePath, ...live }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /no longer running/);
    assert.ok(error.message.includes(lock), "names the lock file");
    assert.match(error.message, /delete/);
    return true;
  });

  assert.equal(fs.readFileSync(lock, "utf8"), held, "left as it was");
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes").map((row) => row.content),
    ["a note that only exists before the restore"]
  );
});

test("a restore that cannot write its lock removes it again and changes nothing", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  const full = {
    ...fs,
    writeSync: () => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    },
  };

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: full }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /ENOSPC/);
    return true;
  });

  assert.equal(fs.existsSync(`${live.databaseFile}.restore-lock`), false, "no empty lock is left to block the next restore");
});

test("a restore lock that cannot be read is not taken over; the error says how to clear it", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  const lock = `${live.databaseFile}.restore-lock`;
  fs.writeFileSync(lock, "not a lock this app wrote");

  await assert.rejects(restoreBackup({ archivePath, ...live }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.ok(error.message.includes(lock), "names the lock file");
    assert.match(error.message, /delete/);
    return true;
  });

  assert.equal(fs.readFileSync(lock, "utf8"), "not a lock this app wrote", "left as it was");
  assert.deepEqual(
    readRows(live.databaseFile, "SELECT content FROM notes").map((row) => row.content),
    ["a note that only exists before the restore"]
  );
});

// Whether this system lets an ordinary user create a file symbolic link
// (Windows needs Developer Mode or an administrator; Linux and macOS do).
const canSymlink = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "symlink-probe-"));

  try {
    fs.writeFileSync(path.join(dir, "target"), "");
    fs.symlinkSync(path.join(dir, "target"), path.join(dir, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

test(
  "a staged upload swapped for a link to the same bytes is caught before the swap",
  { skip: !canSymlink && "this user cannot create symbolic links here (Windows without Developer Mode)" },
  async () => {
    const backedUp = install("backed-up");
    seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
    const archivePath = path.join(tempRoot, "backup.tar.gz");
    await createBackupArchive({ ...backedUp, outFile: archivePath });
    const live = seedLive();
    const before = fs.readdirSync(path.dirname(live.databaseFile)).sort();
    // The link points at a copy elsewhere that the restore does not own:
    // installed, it would break the moment that copy goes.
    const linking = afterStaging(live, (staged) => {
      const name = fs.readdirSync(staged).find((entry) => entry.endsWith(".pdf"));
      const elsewhere = path.join(tempRoot, name);
      fs.renameSync(path.join(staged, name), elsewhere);
      fs.symlinkSync(elsewhere, path.join(staged, name), "file");
    });

    await assert.rejects(restoreBackup({ archivePath, ...live, fs: linking }), (error) => {
      assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
      assert.match(error.message, /changed while the restore ran/);
      return true;
    });

    assert.deepEqual(fs.readdirSync(path.dirname(live.databaseFile)).sort(), before);
    assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
  }
);

test("a staged uploads folder swapped for a link to the unpacked one is caught before the swap", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  // A directory link (a junction on Windows, which needs no privilege) shows
  // every expected file, but points at a folder the restore does not own.
  const linking = afterStaging(live, (staged) => {
    const elsewhere = path.join(tempRoot, "uploads-elsewhere");
    fs.renameSync(staged, elsewhere);
    fs.symlinkSync(elsewhere, staged, "junction");
  });

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: linking }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /changed while the restore ran/);
    return true;
  });

  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
  assert.ok(fs.lstatSync(live.uploadsDir).isDirectory(), "the live uploads folder is still a real folder");
});

test("a folder another program puts at the staged uploads name is never merged into or deleted", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let theirs;
  // While the database copy is made, the uploads copy's name is taken.
  const racing = {
    ...fs,
    copyFileSync: (source, destination, mode) => {
      const name = path.basename(String(destination));
      const prefix = `${path.basename(live.databaseFile)}.restore-`;

      if (name.startsWith(prefix)) {
        const folder = `${live.uploadsDir}.restore-${name.slice(prefix.length)}`;
        fs.mkdirSync(folder);
        theirs = path.join(folder, "their-file.txt");
        fs.writeFileSync(theirs, "another program's file");
      }

      return fs.copyFileSync(source, destination, mode);
    },
  };

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: racing }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    return true;
  });

  assert.equal(fs.readFileSync(theirs, "utf8"), "another program's file", "their file was not deleted");
  assert.deepEqual(fs.readdirSync(path.dirname(theirs)), ["their-file.txt"], "nothing was copied into their folder");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("a restore that cannot read its new lock's identity still removes the lock", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let calls = 0;
  const failingFstat = {
    ...fs,
    fstatSync: (...args) => {
      calls += 1;

      if (calls === 1) {
        throw Object.assign(new Error("EIO: i/o error, fstat"), { code: "EIO" });
      }

      return fs.fstatSync(...args);
    },
  };

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: failingFstat }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    assert.match(error.message, /EIO/);
    return true;
  });

  assert.equal(fs.existsSync(`${live.databaseFile}.restore-lock`), false, "no empty lock is left to block the next restore");
});

test("a restore into an install whose uploads folder's parent does not exist yet creates it", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  // A new computer: neither the data folder nor the uploads folder's parent exists.
  const fresh = {
    databaseFile: path.join(tempRoot, "fresh", "data", "app.db"),
    uploadsDir: path.join(tempRoot, "elsewhere", "Corolla", "uploads"),
  };

  await restoreBackup({ archivePath, ...fresh });

  assert.deepEqual(fs.readdirSync(fresh.uploadsDir).sort(), fs.readdirSync(backedUp.uploadsDir).sort());
  assert.ok(fs.readFileSync(fresh.databaseFile).length > 0);
});

test("a staged copy another program replaces is left alone when the restore gives up", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let theirFolder;
  let theirDatabase;
  // A sync client moves both staged copies away and puts its own in their place.
  const replacing = afterStaging(live, (staged) => {
    const database = fs.readdirSync(path.dirname(live.databaseFile))
      .map((name) => path.join(path.dirname(live.databaseFile), name))
      .find((file) => path.basename(file).startsWith(`${path.basename(live.databaseFile)}.restore-`));
    fs.renameSync(staged, path.join(tempRoot, "moved-away-uploads"));
    fs.mkdirSync(staged);
    theirFolder = staged;
    fs.writeFileSync(path.join(staged, "their-file.txt"), "another program's file");
    fs.renameSync(database, path.join(tempRoot, "moved-away.db"));
    theirDatabase = database;
    fs.writeFileSync(database, "another program's database");
  });

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: replacing }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    return true;
  });

  assert.equal(fs.readFileSync(path.join(theirFolder, "their-file.txt"), "utf8"), "another program's file");
  assert.equal(fs.readFileSync(theirDatabase, "utf8"), "another program's database");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("a file another program adds inside the staged uploads folder is kept when the restore gives up", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let theirs;
  // A sync client drops a conflict copy into the new folder: the re-check
  // stops the restore, and cleanup must not take that file with it.
  const adding = afterStaging(live, (staged) => {
    fs.mkdirSync(path.join(staged, "sync-client"));
    theirs = path.join(staged, "sync-client", "conflict copy.pdf");
    fs.writeFileSync(theirs, "%PDF-1.4 another program's file");
  });

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: adding }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    return true;
  });

  assert.equal(fs.readFileSync(theirs, "utf8"), "%PDF-1.4 another program's file");
  // Everything the restore copied there is gone; only their file is left.
  assert.deepEqual(fs.readdirSync(path.dirname(path.dirname(theirs))), ["sync-client"]);
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("an uploads path written with a trailing separator restores beside the folder, not inside it", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();

  await restoreBackup({ archivePath, databaseFile: live.databaseFile, uploadsDir: `${live.uploadsDir}${path.sep}` });

  assert.deepEqual(fs.readdirSync(live.uploadsDir).sort(), fs.readdirSync(backedUp.uploadsDir).sort());
  const besideUploads = fs.readdirSync(path.dirname(live.uploadsDir));
  assert.ok(besideUploads.some((name) => name.startsWith("uploads.pre-restore-")), besideUploads.join(", "));
});

test("a file another program puts at one of the backup's names in the staged folder is kept when the restore gives up", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let theirs;
  // Right after the staged folder is made, a sync client writes its own copy
  // of one of the backup's PDFs there: the restore must not copy over it, and
  // must not delete it when it gives up.
  const racing = {
    ...fs,
    mkdirSync: (target, options) => {
      const made = fs.mkdirSync(target, options);

      if (!options?.recursive && path.basename(String(target)).startsWith(`${path.basename(live.uploadsDir)}.restore-`)) {
        theirs = path.join(String(target), pdfNames[0]);
        fs.writeFileSync(theirs, "%PDF-1.4 the sync client's version");
      }

      return made;
    },
  };

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: racing }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    return true;
  });

  assert.equal(fs.readFileSync(theirs, "utf8"), "%PDF-1.4 the sync client's version");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("a staged PDF another program replaces with its own file is kept when the restore gives up", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let theirs;
  // A sync client deletes one copied PDF and saves its own under that name:
  // the re-check stops the restore, and cleanup must leave the new file.
  const replacing = afterStaging(live, (staged) => {
    theirs = path.join(staged, pdfNames[0]);
    fs.rmSync(theirs);
    fs.writeFileSync(theirs, "%PDF-1.4 the sync client's version");
  });

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: replacing }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    return true;
  });

  assert.equal(fs.readFileSync(theirs, "utf8"), "%PDF-1.4 the sync client's version");
  assert.deepEqual(fs.readdirSync(path.dirname(theirs)), [pdfNames[0]], "only their file is left");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});

test("staged files another program rewrites in place are kept when the restore gives up", async () => {
  const backedUp = install("backed-up");
  seedInstall({ ...backedUp, notes: ["from the backup"], files: UPLOADS });
  const archivePath = path.join(tempRoot, "backup.tar.gz");
  await createBackupArchive({ ...backedUp, outFile: archivePath });
  const live = seedLive();
  let theirPdf;
  let theirDatabase;
  // The same file (same identity) now holds bytes that are not the backup's:
  // they exist nowhere else, so cleanup must not delete them. (On Linux a
  // file deleted and saved again usually gets the same inode, so identity
  // alone cannot tell this apart from the restore's own copy.)
  const rewriting = afterStaging(live, (staged) => {
    theirPdf = path.join(staged, pdfNames[0]);
    fs.writeFileSync(theirPdf, "%PDF-1.4 rewritten by the sync client");
    theirDatabase = fs.readdirSync(path.dirname(live.databaseFile))
      .map((name) => path.join(path.dirname(live.databaseFile), name))
      .find((file) => path.basename(file).startsWith(`${path.basename(live.databaseFile)}.restore-`));
    fs.writeFileSync(theirDatabase, "rewritten by the sync client");
  });

  await assert.rejects(restoreBackup({ archivePath, ...live, fs: rewriting }), (error) => {
    assert.equal(error.outcome, RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE);
    return true;
  });

  assert.equal(fs.readFileSync(theirPdf, "utf8"), "%PDF-1.4 rewritten by the sync client");
  assert.equal(fs.readFileSync(theirDatabase, "utf8"), "rewritten by the sync client");
  assert.deepEqual(fs.readdirSync(path.dirname(theirPdf)), [pdfNames[0]], "the restore's untouched copies are removed");
  assert.deepEqual(fs.readdirSync(live.uploadsDir), ["live-only.pdf"]);
});
