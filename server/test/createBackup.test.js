import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { afterEach, beforeEach } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { createAppDatabase } from "./fixtures/appDatabase.js";

import {
  DISK_SPACE_RESERVE_BYTES,
  createBackupArchive,
  measureBackupSources,
  restoreBackup,
} from "../src/services/backupService.js";
import {
  backupStatusFileFor,
  describeLastBackup,
  recordSuccessfulBackup,
} from "../src/services/backupStatusService.js";
import {
  describeBackupSuccess,
  parseBackupArgs,
  runBackup,
} from "../src/scripts/createBackup.js";

// `npm run backup` is the owner's only scheduled-safe way to make a backup, so
// these tests pin the safety rules: it never overwrites or deletes an existing
// file, it never leaves a half-written .tar.gz that looks complete, a failed run
// never moves "last backup" forward, and the record survives a restore.

const scriptPath = fileURLToPath(new URL("../src/scripts/createBackup.js", import.meta.url));

const NOW = new Date("2026-11-10T12:00:00.000Z");
const EXPECTED_NAME = "corolla-fix-helper-backup-2026-11-10T12-00-00-000Z.tar.gz";

let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-backup-cli-"));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function seedInstall({ withRequiredTables = true, note = "torque caliper bolts" } = {}) {
  const databaseFile = path.join(tempRoot, "live", "data", "app.db");
  const uploadsDir = path.join(tempRoot, "live", "uploads");
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, "brake-guide.pdf"), "%PDF-1.4 brake guide");

  if (withRequiredTables) {
    createAppDatabase(databaseFile);
  }

  const db = new DatabaseSync(databaseFile);

  if (withRequiredTables) {
    db.prepare("INSERT INTO notes (vehicle_id, content) VALUES (1, ?)").run(note);
  } else {
    db.exec("CREATE TABLE unrelated (id INTEGER PRIMARY KEY);");
  }

  db.close();

  return {
    databaseFile,
    uploadsDir,
    statusFile: backupStatusFileFor(databaseFile),
  };
}

function destinationDir() {
  return path.join(tempRoot, "Backups");
}

test("the backup command writes a verified archive to the chosen folder and records it", async () => {
  const install = seedInstall();

  const result = await runBackup({
    destinationDir: destinationDir(),
    ...install,
    now: () => NOW,
    logger: { log() {}, warn() {} },
  });

  // The destination folder did not exist; it is created, and holds exactly the
  // finished archive: no .partial left behind.
  assert.deepEqual(fs.readdirSync(destinationDir()), [EXPECTED_NAME]);
  assert.equal(result.archivePath, path.join(destinationDir(), EXPECTED_NAME));
  assert.equal(result.verification, "passed");
  assert.ok(result.archiveBytes > 0);

  const status = describeLastBackup({ statusFile: install.statusFile, now: () => NOW });
  assert.equal(status.recorded, true);
  assert.equal(status.source, "cli");
  assert.equal(status.destination, result.archivePath);
  assert.equal(status.createdAt, "2026-11-10T12:00:00.000Z");
  assert.equal(status.verification, "passed");
  assert.equal(status.assurance, "verified");
});

test("the backup command never overwrites a file that already has the archive's name", async () => {
  const install = seedInstall();
  fs.mkdirSync(destinationDir(), { recursive: true });
  const existing = path.join(destinationDir(), EXPECTED_NAME);
  fs.writeFileSync(existing, "my only copy");

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
    }),
    /already exists/
  );

  assert.equal(fs.readFileSync(existing, "utf8"), "my only copy");
  assert.deepEqual(fs.readdirSync(destinationDir()), [EXPECTED_NAME]);
  assert.equal(describeLastBackup({ statusFile: install.statusFile }).recorded, false);
});

test("the backup command refuses a destination inside the uploads folder", async () => {
  const install = seedInstall();
  const before = fs.readdirSync(install.uploadsDir);

  await assert.rejects(
    runBackup({
      destinationDir: path.join(install.uploadsDir, "backups"),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
    }),
    /uploads/i
  );

  // It must not even create the folder: the next backup would have archived it.
  assert.deepEqual(fs.readdirSync(install.uploadsDir), before);
});

test("a backup that fails verification leaves no archive and keeps the previous record", async () => {
  const install = seedInstall({ withRequiredTables: false });
  const priorArchive = path.join(tempRoot, "prior.tar.gz");
  fs.writeFileSync(priorArchive, "prior");
  recordSuccessfulBackup({
    statusFile: install.statusFile,
    backup: {
      createdAt: "2026-11-01T09:00:00.000Z",
      source: "cli",
      archivePath: priorArchive,
      archiveBytes: 5,
      verification: { state: "passed", checkedAt: "2026-11-01T09:00:00.000Z" },
    },
  });

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
    }),
    /missing required tables/
  );

  assert.deepEqual(fs.readdirSync(destinationDir()), [], "no .tar.gz and no .partial");
  const status = describeLastBackup({ statusFile: install.statusFile, now: () => NOW });
  assert.equal(status.createdAt, "2026-11-01T09:00:00.000Z");
});

test("--no-verify makes the archive but records it as not test-restored", async () => {
  const install = seedInstall();

  const result = await runBackup({
    destinationDir: destinationDir(),
    verify: false,
    ...install,
    now: () => NOW,
    logger: { log() {}, warn() {} },
  });

  assert.equal(result.verification, "not_run");
  const status = describeLastBackup({ statusFile: install.statusFile, now: () => NOW });
  assert.equal(status.verification, "not_run");
  assert.equal(status.assurance, "created");
});

test("a status file that cannot be written does not fail a backup that succeeded", async () => {
  const install = seedInstall();
  const aFile = path.join(tempRoot, "not-a-folder");
  fs.writeFileSync(aFile, "x");
  const warnings = [];

  const result = await runBackup({
    destinationDir: destinationDir(),
    ...install,
    statusFile: path.join(aFile, "backup-status.json"),
    now: () => NOW,
    logger: { log() {}, warn: (line) => warnings.push(line) },
  });

  assert.equal(result.statusRecorded, false);
  assert.ok(fs.existsSync(result.archivePath), "the archive is kept");
  assert.match(warnings.join("\n"), /could not be saved/i);
});

test("the last-backup record survives restoring an older backup over the live data", async () => {
  const install = seedInstall({ note: "the note as it stood last month" });
  const olderArchive = path.join(tempRoot, "older.tar.gz");
  await createBackupArchive({ ...install, outFile: olderArchive });

  // The owner keeps working, then takes the backup that Settings should report.
  const db = new DatabaseSync(install.databaseFile);
  db.prepare("INSERT INTO notes (vehicle_id, content) VALUES (1, ?)").run("a note added this week");
  db.close();
  const result = await runBackup({
    destinationDir: destinationDir(),
    ...install,
    now: () => NOW,
    logger: { log() {}, warn() {} },
  });

  await restoreBackup({
    archivePath: olderArchive,
    databaseFile: install.databaseFile,
    uploadsDir: install.uploadsDir,
  });

  // The restored database predates the backup, yet Settings still reports it.
  const restored = new DatabaseSync(install.databaseFile, { readOnly: true });
  const notes = restored.prepare("SELECT content FROM notes").all().map((row) => row.content);
  restored.close();
  assert.deepEqual(notes, ["the note as it stood last month"]);

  const status = describeLastBackup({ statusFile: install.statusFile, now: () => NOW });
  assert.equal(status.destination, result.archivePath);
  assert.equal(status.assurance, "verified");
});

test("the backup command refuses to start without room for the archive, and writes nothing", async () => {
  const install = seedInstall();
  const checked = [];

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
      freeBytes: (dir) => {
        checked.push(dir);
        return 1024;
      },
    }),
    (error) => {
      assert.match(error.message, /not enough free disk space/i);
      assert.match(error.message, /MB/);
      return true;
    }
  );

  assert.ok(checked.length > 0, "free space was actually checked");
  assert.equal(fs.existsSync(destinationDir()), false, "not even the folder was created");
  assert.equal(describeLastBackup({ statusFile: install.statusFile, now: () => NOW }).recorded, false);
});

test("the success report lists the documents whose PDF was already missing", () => {
  const lines = describeBackupSuccess({
    archivePath: path.join(destinationDir(), EXPECTED_NAME),
    archiveBytes: 4096,
    verification: "passed",
    statusRecorded: true,
    files: 1445,
    documentsWithoutFile: [1],
  });

  assert.match(lines.join("\n"), /1,445 files/);
  assert.match(lines.join("\n"), /1 document has no PDF in this backup.*#1/);
});

test("parseBackupArgs takes one folder and an optional --no-verify, in either order", () => {
  const cases = [
    { argv: ["D:\\Backups"], want: { destination: "D:\\Backups", verify: true } },
    { argv: ["D:\\Backups", "--no-verify"], want: { destination: "D:\\Backups", verify: false } },
    { argv: ["--no-verify", "/mnt/backups"], want: { destination: "/mnt/backups", verify: false } },
  ];

  for (const { argv, want } of cases) {
    assert.deepEqual(parseBackupArgs(argv), want, argv.join(" "));
  }
});

test("parseBackupArgs rejects a missing folder, extra folders, and unknown options", () => {
  for (const argv of [[], ["--no-verify"], ["a", "b"], ["a", "--bogus"], ["--force", "a"]]) {
    const parsed = parseBackupArgs(argv);

    assert.match(parsed.error, /Usage: npm run backup/, argv.join(" "));
  }
});

test("the success report names the archive and does not claim an unverified backup was tested", () => {
  const archivePath = path.join(destinationDir(), EXPECTED_NAME);

  const verified = describeBackupSuccess({
    archivePath,
    archiveBytes: 2048,
    verification: "passed",
    statusRecorded: true,
  }).join("\n");
  const unverified = describeBackupSuccess({
    archivePath,
    archiveBytes: 2048,
    verification: "not_run",
    statusRecorded: true,
  }).join("\n");

  assert.ok(verified.includes(archivePath));
  assert.match(verified, /passed a test restore/i);
  assert.ok(unverified.includes(archivePath));
  assert.match(unverified, /not verified/i);
  assert.doesNotMatch(unverified, /passed/i);
});

test("running the script prints the archive path and exits 0; with no folder it prints usage and exits 1", () => {
  const install = seedInstall();
  const env = {
    ...process.env,
    DATABASE_FILE: install.databaseFile,
    UPLOADS_DIR: install.uploadsDir,
  };

  const ok = spawnSync(process.execPath, [scriptPath, destinationDir()], { env, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const [archiveName] = fs.readdirSync(destinationDir());
  assert.match(archiveName, /^corolla-fix-helper-backup-.*\.tar\.gz$/);
  assert.ok(ok.stdout.includes(path.join(destinationDir(), archiveName)), ok.stdout);
  assert.equal(describeLastBackup({ statusFile: install.statusFile }).assurance, "verified");

  const usage = spawnSync(process.execPath, [scriptPath], { env, encoding: "utf8" });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /Usage: npm run backup/);
});

test("a run that loses the race for the archive name leaves the other run's file alone", async () => {
  const install = seedInstall();
  const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);
  const theirs = Buffer.from("another backup run's archive, still being written");

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
      // Runs after this run checked that the name was free and before it
      // opens the file: the moment a second run started in the same
      // millisecond would create it.
      freeBytes: () => {
        if (!fs.existsSync(partial)) {
          fs.mkdirSync(destinationDir(), { recursive: true });
          fs.writeFileSync(partial, theirs);
        }

        return Number.MAX_SAFE_INTEGER;
      },
    }),
    /exists/i
  );

  assert.ok(fs.existsSync(partial), "the other run's file was not removed");
  assert.ok(fs.readFileSync(partial).equals(theirs), "and not changed");
});

test("the backup command adds up what the archive and the test restore need when they share a drive", async () => {
  const install = seedInstall();
  const { databaseBytes, uploadsBytes } = measureBackupSources(install);
  const backupBytes = databaseBytes + uploadsBytes;
  // Room for the archive or for the test restore (the unpacked backup plus a
  // second database copy for the startup check), but not for both at once.
  const free = DISK_SPACE_RESERVE_BYTES + backupBytes + databaseBytes + 512;
  const destination = destinationDir();

  await assert.rejects(
    runBackup({
      destinationDir: destination,
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
      freeBytes: () => free,
      drive: () => "C:",
    }),
    /not enough free disk space/i
  );
  assert.equal(fs.existsSync(destination), false, "nothing was written");

  // The same room on two separate drives is enough.
  const result = await runBackup({
    destinationDir: destination,
    ...install,
    now: () => NOW,
    logger: { log() {}, warn() {} },
    freeBytes: () => free,
    drive: (dir) => (path.resolve(dir).startsWith(path.resolve(destination)) ? "D:" : "C:"),
  });
  assert.equal(result.verification, "passed");
});

test("a failed run leaves its .partial in place if another file has replaced it, and says so", async () => {
  const install = seedInstall();
  const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);
  const movedAside = path.join(tempRoot, "moved-aside.partial");
  const replacement = Buffer.from("a file a sync client put at the same path");
  const warnings = [];

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn: (message) => warnings.push(message) },
      // While the archive is checked, something moves it aside and puts
      // another file at its name; then the check fails.
      verifyArchive: async () => {
        fs.renameSync(partial, movedAside);
        fs.writeFileSync(partial, replacement);
        throw new Error("the test restore failed");
      },
    }),
    /the test restore failed/
  );

  assert.ok(fs.readFileSync(partial).equals(replacement), "the replacement was not removed or changed");
  assert.match(warnings.join("\n"), /replaced by another file/);
});

test("a failed run whose .partial cannot be removed still reports why it failed, and names the leftover file", async () => {
  const install = seedInstall();
  const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);
  const warnings = [];
  const lockedFs = {
    ...fs,
    rmSync: (target, options) => {
      if (path.resolve(String(target)) === partial) {
        throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      }

      return fs.rmSync(target, options);
    },
  };

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      fs: lockedFs,
      logger: { log() {}, warn: (message) => warnings.push(message) },
      verifyArchive: async () => {
        throw new Error("the test restore failed");
      },
    }),
    /the test restore failed/
  );

  assert.ok(fs.existsSync(partial), "precondition: the removal really failed");
  assert.match(warnings.join("\n"), /could not be removed/);
  assert.ok(warnings.join("\n").includes(partial), "the warning names the leftover file");
});

test("the size estimate follows the data the snapshot will hold, not a large write-ahead log that has not been folded back", () => {
  const install = seedInstall();
  const writer = new DatabaseSync(install.databaseFile);
  writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
  const update = writer.prepare("UPDATE notes SET content = ? WHERE id = 1");

  try {
    // Rewriting one note again and again appends to the log each time; the
    // live data stays one note long.
    for (let round = 0; round < 12; round += 1) {
      update.run(String(round).repeat(512 * 1024));
    }

    const walBytes = fs.statSync(`${install.databaseFile}-wal`).size;
    const snapshotFile = path.join(tempRoot, "snapshot.db");
    writer.exec(`VACUUM INTO '${snapshotFile.replace(/'/g, "''")}'`);
    const snapshotBytes = fs.statSync(snapshotFile).size;
    const { databaseBytes } = measureBackupSources(install);

    assert.ok(walBytes > 4 * snapshotBytes, `precondition: the log (${walBytes}) dwarfs the data (${snapshotBytes})`);
    assert.ok(databaseBytes >= snapshotBytes, `the estimate (${databaseBytes}) covers the snapshot (${snapshotBytes})`);
    assert.ok(databaseBytes < walBytes / 2, `the estimate (${databaseBytes}) does not count the whole log (${walBytes})`);
  } finally {
    writer.close();
  }
});

test("the size estimate falls back to the file sizes when the database cannot be read", () => {
  const install = seedInstall();
  fs.writeFileSync(install.databaseFile, Buffer.alloc(8192, 7));

  assert.equal(measureBackupSources(install).databaseBytes, 8192);
});

test("a file that takes the archive's name just before the backup is published is never overwritten", async () => {
  const install = seedInstall();
  const archivePath = path.join(destinationDir(), EXPECTED_NAME);
  const theirs = Buffer.from("a file another program saved under the same name");
  // Whatever call publishes the archive, the other file arrives just before it.
  const arriveFirst = (operation) => (from, to, ...rest) => {
    if (path.resolve(String(to)) === archivePath && !fs.existsSync(archivePath)) {
      fs.writeFileSync(archivePath, theirs);
    }

    return operation(from, to, ...rest);
  };
  const racingFs = { ...fs, renameSync: arriveFirst(fs.renameSync), linkSync: arriveFirst(fs.linkSync) };

  await assert.rejects(
    runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: racingFs, logger: { log() {}, warn() {} } }),
    /already exists/
  );

  assert.ok(fs.readFileSync(archivePath).equals(theirs), "the other file was not overwritten");
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
});

test("a .partial replaced after it passed its test restore is never published as this backup", async () => {
  const install = seedInstall();
  const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);
  const replacement = Buffer.from("not the archive that was checked");
  const warnings = [];

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn: (message) => warnings.push(message) },
      // The check passes; then something swaps the file before it is published.
      verifyArchive: async () => {
        fs.renameSync(partial, path.join(tempRoot, "checked.partial"));
        fs.writeFileSync(partial, replacement);
      },
    }),
    /replaced/
  );

  assert.equal(fs.existsSync(path.join(destinationDir(), EXPECTED_NAME)), false, "nothing was published");
  assert.ok(fs.readFileSync(partial).equals(replacement), "the replacement was left alone");
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
});

// What a drive without hard links reports: Windows on FAT32/exFAT
// ("Incorrect function", which libuv calls EISDIR), Linux on vfat (EPERM),
// macOS and network shares (ENOTSUP).
for (const code of ["EISDIR", "EPERM", "ENOTSUP"]) {
  test(`a backup folder on a drive without hard links (${code}) still gets its archive`, async () => {
    const install = seedInstall();
    const noLinks = {
      ...fs,
      linkSync: () => {
        throw Object.assign(new Error(`${code}: link`), { code });
      },
    };

    const result = await runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: noLinks, logger: { log() {}, warn() {} } });

    assert.equal(result.verification, "passed");
    assert.equal(fs.existsSync(path.join(destinationDir(), EXPECTED_NAME)), true);
    assert.equal(fs.existsSync(path.join(destinationDir(), `${EXPECTED_NAME}.partial`)), false);
  });
}

test("a .partial a program holds open is not published by a rename instead; the backup fails and names it", async () => {
  const install = seedInstall();
  const renames = [];
  const locked = {
    ...fs,
    linkSync: () => {
      throw Object.assign(new Error("EBUSY: resource busy or locked, link"), { code: "EBUSY" });
    },
    renameSync: (from, to) => {
      renames.push(to);
      return fs.renameSync(from, to);
    },
  };

  await assert.rejects(
    runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: locked, logger: { log() {}, warn() {} } }),
    (error) => error.message.includes(EXPECTED_NAME) && /EBUSY/.test(error.message) && /nothing was published/i.test(error.message)
  );

  assert.deepEqual(renames, [], "no rename was attempted");
  assert.equal(fs.existsSync(path.join(destinationDir(), EXPECTED_NAME)), false);
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
});

test("on a drive without hard links, a .partial swapped just before the rename is not published", async () => {
  const install = seedInstall();
  const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);
  const replacement = Buffer.from("swapped in while the link failed");
  const swapping = {
    ...fs,
    linkSync: () => {
      fs.renameSync(partial, path.join(tempRoot, "checked.partial"));
      fs.writeFileSync(partial, replacement);
      throw Object.assign(new Error("EISDIR: link"), { code: "EISDIR" });
    },
  };

  await assert.rejects(
    runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: swapping, logger: { log() {}, warn() {} } }),
    /replaced/
  );

  assert.equal(fs.existsSync(path.join(destinationDir(), EXPECTED_NAME)), false, "nothing was published");
  assert.ok(fs.readFileSync(partial).equals(replacement), "the replacement was left alone");
});

test("a .partial rewritten in place after its test restore is never published as this backup", async () => {
  const install = seedInstall();
  const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);

  await assert.rejects(
    runBackup({
      destinationDir: destinationDir(),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
      // Same file, new bytes: its identity alone cannot tell.
      verifyArchive: async () => {
        fs.appendFileSync(partial, "bytes added after the check");
      },
    }),
    /changed|replaced/
  );

  assert.equal(fs.existsSync(path.join(destinationDir(), EXPECTED_NAME)), false, "nothing was published");
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
});

test("a .partial swapped just before it is linked is unpublished again, and a name that cannot be removed is named", async () => {
  const install = seedInstall();
  const archivePath = path.join(destinationDir(), EXPECTED_NAME);
  const partial = `${archivePath}.partial`;
  const swapping = {
    ...fs,
    // Another program swaps the .partial in the instant before the link, so
    // the new name points at its file.
    linkSync: (from, to) => {
      fs.renameSync(partial, path.join(tempRoot, "checked.partial"));
      fs.writeFileSync(partial, "another program's file");
      fs.linkSync(from, to);
    },
    rmSync: (target, options) => {
      if (path.resolve(String(target)) === archivePath) {
        throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      }

      return fs.rmSync(target, options);
    },
  };

  await assert.rejects(
    runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: swapping, logger: { log() {}, warn() {} } }),
    (error) => /replaced/.test(error.message) && error.message.includes(archivePath) && /could not be removed/.test(error.message)
  );

  assert.equal(fs.readFileSync(partial, "utf8"), "another program's file", "the other program's file is kept");
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
});

test("a file another program puts at the published name right after the link is left alone", async () => {
  const install = seedInstall();
  const archivePath = path.join(destinationDir(), EXPECTED_NAME);
  const theirs = "another program's file, saved over the new name";
  const swapping = {
    ...fs,
    linkSync: (from, to) => {
      fs.linkSync(from, to);
      fs.rmSync(to);
      fs.writeFileSync(to, theirs);
    },
  };

  await assert.rejects(
    runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: swapping, logger: { log() {}, warn() {} } }),
    (error) => /taken by another file/.test(error.message) && error.message.includes(archivePath)
  );

  assert.equal(fs.readFileSync(archivePath, "utf8"), theirs, "their file was not removed");
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
});

test("a published backup leaves no .partial behind and is the file that was checked", async () => {
  const install = seedInstall();
  let checked = null;

  const result = await runBackup({
    destinationDir: destinationDir(),
    ...install,
    now: () => NOW,
    logger: { log() {}, warn() {} },
    verifyArchive: async ({ archivePath }) => {
      checked = fs.readFileSync(archivePath);
    },
  });

  assert.ok(fs.readFileSync(result.archivePath).equals(checked));
  assert.deepEqual(fs.readdirSync(destinationDir()), [EXPECTED_NAME]);
});

test("on a drive without hard links, a file saved over the new name right after the rename is not called this backup or marked for deletion", async () => {
  const install = seedInstall();
  const archivePath = path.join(destinationDir(), EXPECTED_NAME);
  const theirs = "another program's file, saved over the new name";
  const racing = {
    ...fs,
    linkSync: () => {
      throw Object.assign(new Error("EISDIR: link"), { code: "EISDIR" });
    },
    renameSync: (from, to) => {
      fs.renameSync(from, to);

      if (path.resolve(String(to)) === archivePath) {
        fs.rmSync(to);
        fs.writeFileSync(to, theirs);
      }
    },
  };

  await assert.rejects(
    runBackup({ destinationDir: destinationDir(), ...install, now: () => NOW, fs: racing, logger: { log() {}, warn() {} } }),
    (error) => {
      assert.ok(error.message.includes(archivePath), "names the file");
      assert.match(error.message, /not the backup this run checked/);
      assert.doesNotMatch(error.message, /delete it/, "it may be another program's file");
      return true;
    }
  );

  assert.equal(fs.readFileSync(archivePath, "utf8"), theirs, "their file was left alone");
  assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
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
  "a .partial swapped for a link to the checked file is not published",
  { skip: !canSymlink && "this user cannot create symbolic links here (Windows without Developer Mode)" },
  async () => {
    const install = seedInstall();
    const partial = path.join(destinationDir(), `${EXPECTED_NAME}.partial`);
    const archivePath = path.join(destinationDir(), EXPECTED_NAME);
    const moved = path.join(tempRoot, "checked.partial");

    await assert.rejects(
      runBackup({
        destinationDir: destinationDir(),
        ...install,
        now: () => NOW,
        logger: { log() {}, warn() {} },
        // A link at the old name reports the original file's identity, size,
        // and time through stat, while the name itself is no longer that file:
        // published, the backup would be a link to a file kept elsewhere.
        verifyArchive: async () => {
          fs.renameSync(partial, moved);
          fs.symlinkSync(moved, partial, "file");
        },
      }),
      /replaced/
    );

    assert.equal(fs.lstatSync(archivePath, { throwIfNoEntry: false }), undefined, "nothing was published");
    assert.ok(fs.lstatSync(partial).isSymbolicLink(), "the link was left alone");
    assert.equal(fs.existsSync(install.statusFile), false, "nothing was recorded");
  }
);

test("the backup command refuses a destination in a folder inside uploads whose name starts with two dots", async () => {
  const install = seedInstall();
  const before = fs.readdirSync(install.uploadsDir);

  // "..backups" is a folder name, not a step up: it is inside the uploads folder.
  await assert.rejects(
    runBackup({
      destinationDir: path.join(install.uploadsDir, "..backups"),
      ...install,
      now: () => NOW,
      logger: { log() {}, warn() {} },
    }),
    /uploads/i
  );

  assert.deepEqual(fs.readdirSync(install.uploadsDir), before);
});
