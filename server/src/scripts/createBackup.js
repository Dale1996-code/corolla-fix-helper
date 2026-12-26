// CLI: write a backup archive into a folder you choose.
//
// Usage:
//   npm run backup -- "D:\Backups"
//   npm run backup -- "D:\Backups" --no-verify
//
// The archive is the same one Settings -> Export backup downloads (database +
// uploads + a manifest listing every file's SHA-256), named
// corolla-fix-helper-backup-<timestamp>.tar.gz. It is safe to run while the app
// is running: the database is read through SQLite's VACUUM INTO, which includes
// everything committed so far.
//
// Safety rules, each pinned by test/createBackup.test.js:
//   - It never overwrites or deletes an existing file. A name collision stops it.
//   - The archive is written as <name>.partial and renamed into place only once
//     it is complete (and, unless --no-verify, once a test restore of it passed),
//     so a .tar.gz in your folder is never half-written.
//   - A failed run removes only the .partial it created and leaves the "last
//     backup" record (backup-status.json) exactly as it was.
//   - It refuses a folder inside the uploads folder, which would make each
//     backup contain the one before it.
//   - It checks free space first (the backup folder's drive and the temp
//     drive) and refuses to start rather than fill a disk.

import fsDefault from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import {
  assertFreeSpaceForAll,
  availableBytes,
  createBackupArchive,
  driveOf,
  isSameOrInside,
  measureBackupSources,
  removeOwnFile,
  verifyBackupArchive,
} from "../services/backupService.js";
import { backupStatusFileFor, recordSuccessfulBackup } from "../services/backupStatusService.js";

const USAGE = 'Usage: npm run backup -- "<folder>" [--no-verify]';

/**
 * Split the command line into the destination folder and whether to verify.
 * Returns `{ error }` for anything that is not one folder plus the optional
 * --no-verify, so a typo such as `--force` is refused rather than ignored.
 */
export function parseBackupArgs(argv) {
  let destination = null;
  let verify = true;

  for (const arg of argv) {
    if (arg === "--no-verify") {
      verify = false;
    } else if (arg.startsWith("--")) {
      return { error: `Unknown option ${arg}.\n${USAGE}` };
    } else if (destination === null) {
      destination = arg;
    } else {
      return { error: `Give one backup folder only.\n${USAGE}` };
    }
  }

  return destination === null ? { error: USAGE } : { destination, verify };
}

const sameFile = (stats, identity) =>
  Boolean(stats && identity && stats.dev === identity.dev && stats.ino === identity.ino);

// The same regular file with the same bytes as when this run finished writing
// it: an in-place rewrite keeps the file's identity but changes its size or
// time. Read with lstat, so a symbolic link at the name never passes for the
// file it points at.
const unchangedSince = (stats, written) =>
  Boolean(
    stats?.isFile() &&
      sameFile(stats, written) &&
      stats.size === written.size &&
      stats.mtimeNs === written.mtimeNs
  );

// What a drive without hard links answers when asked for one: Windows on
// FAT32 and exFAT ("Incorrect function", which libuv reports as EISDIR),
// Linux on vfat (EPERM), macOS and network shares (ENOTSUP, EOPNOTSUPP,
// EINVAL, ENOSYS). Anything else (a file held open, EBUSY) fails the backup
// rather than fall back to a rename.
const NO_HARD_LINKS = new Set(["EISDIR", "EPERM", "ENOTSUP", "EOPNOTSUPP", "EINVAL", "ENOSYS"]);

const errorCode = (error) =>
  error && typeof error === "object" && "code" in error ? String(error.code) : "";

const reasonOf = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Give the checked `.partial` its real name, never over another file and
 * never publishing a file other than the one this run wrote and checked (a
 * sync client or another program may swap or rewrite files while a backup
 * runs). `written` is the file's identity, size, and time when it was
 * finished. A hard link takes the name only if nothing holds it, in one step;
 * the `.partial` name is dropped afterwards. A drive without hard links gets
 * a check and then a rename, which leaves a moment in which a file arriving at
 * that exact name would be replaced. Every check is a moment before the step
 * it guards: Windows offers no way to make a check and a rename, link, or
 * removal one step.
 */
function publishArchive({ fs, partialPath, archivePath, written, alreadyExists, logger }) {
  const replaced = () =>
    new Error(
      `${partialPath} was changed, replaced, or removed by another program after this run wrote and checked it, so it was not published. Nothing was overwritten.`
    );
  const statOf = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  const stillWritten = (file) => unchangedSince(statOf(file), written);

  if (!stillWritten(partialPath)) {
    throw replaced();
  }

  try {
    fs.linkSync(partialPath, archivePath);
  } catch (error) {
    const code = errorCode(error);

    if (code === "EEXIST") {
      throw alreadyExists(archivePath);
    }

    if (!NO_HARD_LINKS.has(code)) {
      throw new Error(
        `The checked backup ${partialPath} could not be given its name ${archivePath} (${reasonOf(error)}), so nothing was published. If another program has the file open, close it and run the backup again.`,
        { cause: error }
      );
    }

    // This drive has no hard links: check, then rename.
    if (fs.existsSync(archivePath)) {
      throw alreadyExists(archivePath);
    }

    if (!stillWritten(partialPath)) {
      throw replaced();
    }

    fs.renameSync(partialPath, archivePath);

    if (!stillWritten(archivePath)) {
      // Either the .partial was swapped in the instant before the rename or a
      // file was saved over the new name just after it: the file there may be
      // another program's, so it is left alone.
      throw new Error(
        `${archivePath} is not the backup this run checked: another program changed the backup folder while the backup was being published. It was not recorded as a backup and was left as it is; check what it is before deleting it, and run the backup again.`,
        { cause: error }
      );
    }

    return;
  }

  if (!stillWritten(archivePath)) {
    const atName = statOf(archivePath);

    if (!sameFile(atName, statOf(partialPath))) {
      // The name now holds a file this run did not link: another program's.
      throw new Error(
        `${archivePath} was taken by another file just as this backup was published, so that file was left alone and this backup was not published. Run the backup again.`
      );
    }

    // The .partial was swapped just before the link, so the new name points at
    // the other program's file, which also keeps its .partial name. Only the
    // name this run just made is removed.
    try {
      fs.rmSync(archivePath);
    } catch (error) {
      const failure = replaced();
      failure.message += ` The name ${archivePath}, which this run made, points at that other file and could not be removed (${reasonOf(error)}): it is not a backup, delete it.`;
      throw failure;
    }

    throw replaced();
  }

  const note = removeOwnFile(partialPath, written, fs);

  if (note) {
    logger.warn(note);
  }
}

/**
 * Make one backup. Resolves with `{ archivePath, archiveBytes, verification,
 * statusRecorded, files, documentsWithoutFile }`, where `verification` is
 * "passed" or "not_run" and `files` counts the database and uploads the
 * manifest lists; rejects with the reason otherwise, having left every
 * existing file untouched.
 */
export async function runBackup({
  destinationDir,
  verify = true,
  databaseFile = config.databaseFile,
  uploadsDir = config.uploadsDir,
  statusFile = backupStatusFileFor(databaseFile),
  now = () => new Date(),
  logger = console,
  freeBytes = availableBytes,
  drive = driveOf,
  fs = fsDefault,
  verifyArchive = verifyBackupArchive,
}) {
  const destination = path.resolve(destinationDir);

  if (isSameOrInside(uploadsDir, destination)) {
    throw new Error(
      `The backup folder ${destination} is inside your uploads folder (${uploadsDir}), ` +
        "so every backup would contain the one before it. Choose a folder outside it."
    );
  }

  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const archivePath = path.join(destination, `corolla-fix-helper-backup-${stamp}.tar.gz`);
  const partialPath = `${archivePath}.partial`;
  const alreadyExists = (target) =>
    new Error(`${target} already exists, so nothing was written. Nothing was overwritten.`);

  for (const target of [archivePath, partialPath]) {
    if (fs.existsSync(target)) {
      throw alreadyExists(target);
    }
  }

  // Compressed PDFs barely shrink, so the archive is planned at full size.
  // The temp folder first holds the database snapshot, which is deleted once
  // the archive is written, then (to verify) one unpacked copy of the whole
  // backup plus a second copy of the database for the startup check, while
  // the archive still sits in the destination. On one drive, they add up.
  const { databaseBytes, uploadsBytes } = measureBackupSources({ databaseFile, uploadsDir });
  assertFreeSpaceForAll(
    [
      { dir: destination, bytes: databaseBytes + uploadsBytes, purpose: `in ${destination} for this backup` },
      {
        dir: os.tmpdir(),
        bytes: verify ? 2 * databaseBytes + uploadsBytes : databaseBytes,
        purpose: "in the temp folder to prepare and check it",
      },
    ],
    { freeBytes, drive }
  );

  fs.mkdirSync(destination, { recursive: true });

  let manifest;
  let verification = { state: "not_run", checkedAt: null };
  // The .partial is this run's only once createBackupArchive has finished it:
  // that function opens it exclusively and removes it itself if it fails
  // after opening. Before then, a file at that path belongs to someone else
  // (a second run that started in the same millisecond) and is left alone.
  // After, it is removed only while it is still the same file (removeOwnFile).
  /** @type {{ dev: bigint, ino: bigint } | null | undefined} */
  let partialIdentity;
  // Its identity, size, and time once finished, so a rewrite in place
  // (same identity, new bytes) is not published as the checked backup.
  /** @type {{ dev: bigint, ino: bigint, size: bigint, mtimeNs: bigint } | null} */
  let written = null;

  try {
    logger.log(`Creating the backup in ${destination} ...`);
    let identity;
    ({ manifest, identity } = await createBackupArchive({
      databaseFile,
      uploadsDir,
      outFile: partialPath,
      now,
    }));
    partialIdentity = identity;
    const finished = fs.lstatSync(partialPath, { bigint: true, throwIfNoEntry: false });

    if (finished?.isFile() && sameFile(finished, identity)) {
      written = { dev: finished.dev, ino: finished.ino, size: finished.size, mtimeNs: finished.mtimeNs };
    }

    if (verify) {
      logger.log(
        "Verifying: unpacking the archive in a scratch folder, checking its database, and checking every file against its SHA-256 ..."
      );
      await verifyArchive({ archivePath: partialPath, freeBytes });
      verification = { state: "passed", checkedAt: now().toISOString() };
    }

    publishArchive({ fs, partialPath, archivePath, written, alreadyExists, logger });
  } catch (error) {
    const note = partialIdentity === undefined ? null : removeOwnFile(partialPath, partialIdentity, fs);

    if (note) {
      logger.warn(note);
    }

    throw error;
  }

  const archiveBytes = fs.statSync(archivePath).size;
  let statusRecorded = true;

  try {
    recordSuccessfulBackup({
      statusFile,
      backup: {
        createdAt: manifest.createdAt,
        source: "cli",
        archivePath,
        archiveBytes,
        verification,
      },
    });
  } catch (error) {
    // The archive is good; a note about it that cannot be saved must not turn a
    // finished backup into a failure.
    statusRecorded = false;
    logger.warn(
      `The backup was made, but the "last backup" note could not be saved: ${error.message}`
    );
  }

  return {
    archivePath,
    archiveBytes,
    verification: verification.state,
    statusRecorded,
    files: manifest.files.length,
    documentsWithoutFile: manifest.documentsWithoutFile,
  };
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

/** The lines to print after a successful backup. */
export function describeBackupSuccess({
  archivePath,
  archiveBytes,
  verification,
  statusRecorded,
  files = null,
  documentsWithoutFile = [],
}) {
  const lines = [`Backup created: ${archivePath}`, `Size: ${formatSize(archiveBytes)}`];

  if (files !== null) {
    lines.push(`Contents: ${files.toLocaleString("en-US")} files (the database and every upload), each listed with its SHA-256.`);
  }

  lines.push(
    verification === "passed"
      ? "Verified: the archive passed a test restore (it unpacked, its database passed SQLite's integrity check and this version of the app started on a copy of it, and every file matched its SHA-256)."
      : "Not verified: no test restore was run (--no-verify). The file exists but has not been checked."
  );

  if (documentsWithoutFile.length > 0) {
    const count = documentsWithoutFile.length;
    const ids = documentsWithoutFile.map((id) => `#${id}`).join(", ");
    lines.push(
      `${count} document${count === 1 ? " has" : "s have"} no PDF in this backup (${ids}), because ${count === 1 ? "its file was" : "their files were"} already missing from the uploads folder.`
    );
  }
  lines.push(
    statusRecorded
      ? "Settings will show this as the last backup."
      : "Settings will NOT show this backup, because its note could not be saved (see the warning above)."
  );
  lines.push("Keep a copy somewhere other than this computer.");

  return lines;
}

async function runCli() {
  const parsed = parseBackupArgs(process.argv.slice(2));

  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 1;
    return;
  }

  try {
    const result = await runBackup({ destinationDir: parsed.destination, verify: parsed.verify });

    console.log("");

    for (const line of describeBackupSuccess(result)) {
      console.log(line);
    }
  } catch (error) {
    console.error("");
    console.error(`Backup failed: ${error?.message || String(error)}`);
    console.error("No existing file was changed, and the last-backup record was not updated.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
