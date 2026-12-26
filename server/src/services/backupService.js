// Backup export + restore for the single-vehicle workspace.
//
// A backup is one `.tar.gz` whose root holds:
//
//   database/<name>.db   a consistent snapshot of the SQLite database
//                        (config.databaseFile), taken with VACUUM INTO
//   uploads/...          every uploaded file (config.uploadsDir)
//   manifest.json        written last; lists every other file with its size
//                        and SHA-256 (`files`) and the documents whose PDF was
//                        already missing (`documentsWithoutFile`). An older
//                        archive may have no manifest, or one without `files`:
//                        it still restores, reported as "not_listed".
//
// The archive is written and read in-process by backupArchive.js, never by a
// system tar: Windows' tar.exe crashes on file names its code page cannot
// hold, such as the "❗️" in four real uploads. Archives made by the old tar
// path (GNU tar or bsdtar, format 1) still restore.
//
// Restore is deliberately fail-closed: it extracts and validates the archive
// first, copies the restored data beside the live data, and only then swaps it
// in with renames. The live database (with its WAL sidecars) and the live
// uploads folder are never deleted or overwritten: each is moved aside whole,
// so a failure is undone by moving it back. Every failure reports one of three
// outcomes (RESTORE_OUTCOMES) so the caller never has to guess what happened.
//
// Every external dependency (extract, filesystem, free space, clock) is
// injectable so the logic is testable without an on-disk install, matching the
// DI convention used elsewhere in the server.

import { spawnSync } from "node:child_process";
import fsDefault from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { assertArchiveEntries, BackupArchiveError, collisionKey, extractTarGz, writeTarGz } from "./backupArchive.js";
import { snapshotDatabase } from "./databaseSnapshot.js";

export { BackupArchiveError };

/** @typedef {import("./backupArchive.js").ArchiveEntry} ArchiveEntry */

// First 16 bytes of every SQLite database file (the header string plus its
// terminating NUL). See https://www.sqlite.org/fileformat2.html#the_database_header
export const SQLITE_HEADER = "SQLite format 3\u0000";

export const BACKUP_DATABASE_DIRNAME = "database";
export const BACKUP_UPLOADS_DIRNAME = "uploads";
export const BACKUP_MANIFEST_FILENAME = "manifest.json";

// Bumped only when the on-disk archive layout changes in a breaking way.
export const BACKUP_FORMAT_VERSION = 1;

class BackupValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "BackupValidationError";
  }
}

export { BackupValidationError };

// What a failed restore did to the live data.
export const RESTORE_OUTCOMES = Object.freeze({
  // Nothing live was moved: the database and uploads are exactly as before.
  FAILED_BEFORE_CHANGE: "failed_before_change",
  // Something was moved, and every move was undone.
  ROLLED_BACK: "rolled_back",
  // Something was moved and at least one move could not be undone. Nothing
  // was deleted: `unrestoredMoves` says where each item now sits.
  ROLLBACK_FAILED: "rollback_failed",
});

/**
 * The only error restoreBackup rejects with. `message` is the underlying
 * failure's message and `cause` the underlying error; `outcome` is one of
 * RESTORE_OUTCOMES. A move is `{ from, to, holds }`, where `holds` is
 * "previous" (the owner's data, moved aside from `from`) or "restored" (the
 * backup's copy, moved into the live path `to`).
 */
export class RestoreError extends Error {
  /**
   * @param {string} message
   * @param {{
   *   outcome: string,
   *   cause?: unknown,
   *   databaseFile?: string | null,
   *   uploadsDir?: string | null,
   *   snapshotDir?: string | null,
   *   previousUploadsDir?: string | null,
   *   unrestoredMoves?: Array<{ from: string, to: string, holds: string, occupied?: boolean }>,
   *   rollbackErrors?: unknown[],
   * }} details
   */
  constructor(
    message,
    {
      outcome,
      cause,
      databaseFile = null,
      uploadsDir = null,
      snapshotDir = null,
      previousUploadsDir = null,
      unrestoredMoves = [],
      rollbackErrors = [],
    }
  ) {
    super(message, { cause });
    this.name = "RestoreError";
    this.outcome = outcome;
    this.databaseFile = databaseFile;
    this.uploadsDir = uploadsDir;
    // Where the previous database and uploads sit when they were NOT moved
    // back (rollback_failed); null otherwise.
    this.snapshotDir = snapshotDir;
    this.previousUploadsDir = previousUploadsDir;
    this.unrestoredMoves = unrestoredMoves;
    this.rollbackErrors = rollbackErrors;
  }
}

function timestampSlug(date) {
  return date.toISOString().replace(/[:.]/g, "-");
}

// Tables every Corolla Fix Helper workspace database must contain. A file that
// opens as SQLite but lacks these is not a real backup of this app and must be
// rejected before it can replace the live data.
export const REQUIRED_BACKUP_TABLES = ["documents", "symptoms", "procedures"];

/**
 * Deeply validate a SQLite database file.
 *
 * A 16-byte header check is not enough: any file beginning with the SQLite
 * magic string would pass. Instead, open the database read-only, run SQLite's
 * own `PRAGMA quick_check` integrity scan, and confirm the application's
 * required tables exist. Throws BackupValidationError on any failure.
 */
function assertValidApplicationDatabase(databaseFile) {
  let connection;

  try {
    connection = new DatabaseSync(databaseFile, { readOnly: true });
  } catch {
    throw new BackupValidationError(
      "Backup database file is not a valid SQLite database."
    );
  }

  try {
    let integrity;

    try {
      integrity = connection.prepare("PRAGMA quick_check").get();
    } catch {
      throw new BackupValidationError(
        "Backup database file is not a valid SQLite database."
      );
    }

    const status = integrity ? integrity.quick_check : null;

    if (status !== "ok") {
      throw new BackupValidationError(
        `Backup database failed its integrity check: ${status ?? "unknown"}.`
      );
    }

    const tableNames = new Set(
      connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name)
    );

    const missing = REQUIRED_BACKUP_TABLES.filter(
      (table) => !tableNames.has(table)
    );

    if (missing.length > 0) {
      throw new BackupValidationError(
        `Backup database is missing required tables: ${missing.join(", ")}.`
      );
    }
  } finally {
    connection.close();
  }
}

function findDatabaseFile(databaseDir, fs) {
  const entries = fs
    .readdirSync(databaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile());

  if (entries.length === 0) {
    throw new BackupValidationError(
      `Backup archive ${BACKUP_DATABASE_DIRNAME}/ directory is empty.`
    );
  }

  // Exactly one file, whatever its name. A SQLite -wal, -shm or -journal file
  // beside the database would be read by the integrity check below, but a
  // restore installs only the database file, so rows that live only in the
  // log would pass every check and then be lost. Backups this app makes hold
  // a single self-contained snapshot.
  if (entries.length > 1) {
    const names = entries.map((entry) => entry.name).sort();
    throw new BackupValidationError(
      `Backup archive ${BACKUP_DATABASE_DIRNAME}/ directory must contain exactly one database file, ` +
        `but it holds ${names.length}: ${names.join(", ")}. A SQLite -wal, -shm or -journal file beside ` +
        "the database can hold rows that a restore would not install. Make the backup with " +
        "npm run backup or the Settings download, which write one self-contained database."
    );
  }

  return path.join(databaseDir, entries[0].name);
}

const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;

function readManifest(rootDir, fs) {
  const manifestPath = path.join(rootDir, BACKUP_MANIFEST_FILENAME);

  if (!fs.existsSync(manifestPath)) {
    return null;
  }

  // A real manifest is a few hundred KB (one line per file); refuse a huge
  // one before reading it into memory.
  const manifestBytes = fs.statSync(manifestPath).size;

  if (manifestBytes > MAX_MANIFEST_BYTES) {
    throw new BackupValidationError(
      `Backup manifest.json is implausibly large (${Math.ceil(manifestBytes / (1024 * 1024))} MB): the archive is damaged or not a backup.`
    );
  }

  let manifest;

  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    throw new BackupValidationError("Backup manifest.json is not valid JSON.");
  }

  // Every manifest this app has written is an object. Valid JSON of another
  // shape (null, a list, a bare string) has been damaged or replaced; reading
  // it as an older backup would skip the per-file check.
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new BackupValidationError("Backup manifest.json is not a JSON object: the archive is damaged or not a backup.");
  }

  const version = Number(manifest.formatVersion);

  if (Number.isInteger(version) && version > BACKUP_FORMAT_VERSION) {
    throw new BackupValidationError(
      `Backup format version ${version} is newer than this app supports (${BACKUP_FORMAT_VERSION}).`
    );
  }

  return manifest;
}

// A document's file is `uploads/<name>`, where <name> is chosen exactly as
// documentService.resolveStoredFilePath chooses it (stored_filename, else the
// base name of file_path), so "has no file in this backup" means the same
// thing the PDF route would find. Copied rather than imported: that module
// loads config.js and the live database.
/** Whether `filePath` is a regular file (not a folder, not missing). */
function isFile(filePath, fs) {
  return fs.statSync(filePath, { throwIfNoEntry: false })?.isFile() === true;
}

function documentFileName(row) {
  const name = row.stored_filename || path.basename(String(row.file_path || ""));
  return name ? path.basename(String(name)) : "";
}

/**
 * The ids of documents whose file is absent, read-only from `databaseFile`.
 * `hasUpload(name)` says whether uploads/<name> exists. A database without the
 * documents columns (a test fixture) has none to report.
 */
function listDocumentsWithoutFile(databaseFile, hasUpload) {
  let connection;

  try {
    connection = new DatabaseSync(databaseFile, { readOnly: true });
  } catch {
    return [];
  }

  try {
    const columns = new Set(
      connection.prepare("SELECT name FROM pragma_table_info('documents')").all().map((row) => row.name)
    );

    if (!columns.has("stored_filename")) {
      return [];
    }

    const filePath = columns.has("file_path") ? "file_path" : "NULL AS file_path";

    return connection
      .prepare(`SELECT id, stored_filename, ${filePath} FROM documents ORDER BY id`)
      .all()
      .filter((row) => {
        const name = documentFileName(row);
        return !name || !hasUpload(name);
      })
      .map((row) => Number(row.id));
  } finally {
    connection.close();
  }
}

function sha256OfFile(filePath, fs) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(filePath, "r");

  try {
    let bytesRead;

    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }

  return hash.digest("hex");
}

// The files under an extracted backup, keyed by archive name (`prefix` names
// the archive folder `rootDir` stands for). Used when the extractor did not
// report what it wrote (an injected test extractor), and to check the staged
// copy of the uploads before a restore swaps it in.
function hashExtractedTree(rootDir, fs, prefix = "") {
  const files = new Map();

  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(fullPath, name);
      } else if (entry.isFile()) {
        files.set(name, { bytes: fs.statSync(fullPath).size, sha256: sha256OfFile(fullPath, fs) });
      } else {
        // A link or other special file is never hashed through: a link to
        // the right bytes is still not that file (see NOT_A_REGULAR_FILE).
        files.set(name, NOT_A_REGULAR_FILE);
      }
    }
  };

  walk(rootDir, prefix);
  return files;
}

// What hashExtractedTree records for a link or other special file: a size no
// file has, so it never matches a listed or staged file.
const NOT_A_REGULAR_FILE = Object.freeze({ bytes: -1, sha256: "not a regular file" });

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Compare what was extracted with the manifest's `files` list. Every listed
 * file must be present with the same size and SHA-256, and nothing unlisted
 * may be present. Returns `{ state, files, bytes }`, where state is "verified"
 * or, for an older archive without a list, "not_listed".
 */
function checkInventory(manifest, extracted) {
  const actual = new Map([...extracted].filter(([name]) => name !== BACKUP_MANIFEST_FILENAME));
  let bytes = 0;

  for (const [name, file] of actual) {
    if (file.bytes < 0) {
      throw new BackupValidationError(`Backup entry ${name} is a link or another special file, not a regular file.`);
    }
  }

  for (const file of actual.values()) {
    bytes += file.bytes;
  }

  // Only an older backup (no manifest, or one written before the file list
  // existed) is "not listed". A manifest that has the list's key, or the
  // documentsWithoutFile key written beside it, but no usable list has been
  // damaged or edited, and reading it as an older backup would silently skip
  // the per-file check.
  const hasListKeys =
    manifest !== null &&
    typeof manifest === "object" &&
    (Object.hasOwn(manifest, "files") || Object.hasOwn(manifest, "documentsWithoutFile"));

  if (!hasListKeys) {
    return { state: "not_listed", files: actual.size, bytes };
  }

  if (!Array.isArray(manifest.files)) {
    throw new BackupValidationError("Backup manifest.json has a malformed file list.");
  }

  const expected = new Map();

  for (const item of manifest.files) {
    if (
      !item ||
      typeof item.path !== "string" ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      typeof item.sha256 !== "string" ||
      !SHA256_HEX.test(item.sha256) ||
      expected.has(item.path)
    ) {
      throw new BackupValidationError("Backup manifest.json has a malformed file list.");
    }

    expected.set(item.path, item);
  }

  const problems = [];

  for (const [name, item] of expected) {
    const found = actual.get(name);

    if (!found) {
      problems.push(`${name} is missing`);
    } else if (found.bytes !== item.bytes || found.sha256 !== item.sha256) {
      problems.push(`${name} does not match the checksum the backup recorded`);
    }
  }

  for (const name of actual.keys()) {
    if (!expected.has(name)) {
      problems.push(`${name} is not listed in the backup's manifest`);
    }
  }

  if (problems.length > 0) {
    const shown = problems.slice(0, 5).join("; ");
    const more = problems.length > 5 ? `; and ${problems.length - 5} more` : "";
    throw new BackupValidationError(
      `The backup's files do not agree with its manifest (${problems.length} problem${problems.length === 1 ? "" : "s"}): ${shown}${more}. The archive is damaged or was changed after it was made.`
    );
  }

  return { state: "verified", files: expected.size, bytes };
}

/**
 * Validate an already-extracted backup directory.
 *
 * Throws BackupValidationError when the structure is wrong, the database fails
 * its integrity check, a required table is missing, the manifest version is
 * unsupported, or a file differs from the manifest's list. `files` is what the
 * extractor reported writing (name -> { bytes, sha256 }); without it the tree
 * is hashed from disk. Returns the resolved paths, the parsed manifest, the
 * inventory check, and the documents whose file the backup does not hold.
 */
export function validateExtractedBackup(
  rootDir,
  { fs = fsDefault, files = null, checkStartup = runDatabaseStartupCheck, freeBytes = availableBytes } = {}
) {
  const databaseDir = path.join(rootDir, BACKUP_DATABASE_DIRNAME);
  const uploadsDir = path.join(rootDir, BACKUP_UPLOADS_DIRNAME);

  if (!fs.existsSync(databaseDir) || !fs.statSync(databaseDir).isDirectory()) {
    throw new BackupValidationError(
      `Backup archive is missing its ${BACKUP_DATABASE_DIRNAME}/ directory.`
    );
  }

  if (!fs.existsSync(uploadsDir) || !fs.statSync(uploadsDir).isDirectory()) {
    throw new BackupValidationError(
      `Backup archive is missing its ${BACKUP_UPLOADS_DIRNAME}/ directory.`
    );
  }

  const databaseFile = findDatabaseFile(databaseDir, fs);

  assertValidApplicationDatabase(databaseFile);

  const manifest = readManifest(rootDir, fs);
  const inventory = checkInventory(manifest, files ?? hashExtractedTree(rootDir, fs));
  checkStartup(databaseFile, { freeBytes });
  const documentsWithoutFile = listDocumentsWithoutFile(databaseFile, (name) =>
    isFile(path.join(uploadsDir, name), fs)
  );

  return { databaseFile, uploadsDir, manifest, inventory, documentsWithoutFile };
}

const DATABASE_STARTUP_CHECK_SCRIPT = fileURLToPath(new URL("../scripts/databaseStartupCheck.js", import.meta.url));

// How databaseStartupCheck.js marks the reason it failed.
const STARTUP_CHECK_FAILED_PREFIX = "startup-check-failed: ";

/**
 * Prove this version of the app can start on `databaseFile`: copy it to a
 * scratch folder and run the app's own startup database steps on the copy in
 * a child process (every migration, as a real start would). Table names alone
 * are not enough: a database holding bare `documents`, `symptoms`, and
 * `procedures` tables passes them and then stops the app at startup. Older
 * backups pass exactly when the app could upgrade them. The backup's own file
 * is never written; the copy is removed (best effort: a copy Windows still
 * holds open is left in the temp folder rather than turn the result into a
 * different error).
 *
 * @param {string} databaseFile
 * @param {{ freeBytes?: typeof availableBytes, tempDir?: string, fs?: typeof import("node:fs") }} [options]
 */
export function runDatabaseStartupCheck(
  databaseFile,
  { freeBytes = availableBytes, tempDir = os.tmpdir(), fs = fsDefault } = {}
) {
  const bytes = fs.statSync(databaseFile).size;
  assertFreeSpace({
    dir: tempDir,
    neededBytes: bytes,
    purpose: "in the temp folder to check that this version of the app can open the backup's database",
    freeBytes,
  });
  const dir = fs.mkdtempSync(path.join(tempDir, "corolla-fix-helper-startup-check-"));

  try {
    const copy = path.join(dir, "check.db");
    fs.copyFileSync(databaseFile, copy, fs.constants.COPYFILE_EXCL);
    const result = spawnSync(process.execPath, [DATABASE_STARTUP_CHECK_SCRIPT], {
      // An empty uploads folder: the copy's migrations may read uploads (007
      // tolerates missing files) but can never touch the backup's own files.
      // Everything else, SEED_DEMO included, is this process's environment,
      // so the check runs the startup the app itself would run here (the demo
      // seed writes only to the copy and that scratch folder).
      env: { ...process.env, DATABASE_FILE: copy, UPLOADS_DIR: path.join(dir, "uploads") },
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 10 * 60 * 1000,
      windowsHide: true,
    });

    if (result.error) {
      throw new BackupValidationError(
        `The backup's database could not be checked with this version of the app: ${result.error.message}`
      );
    }

    if (result.status !== 0) {
      // The check marks its own reason: the runtime may print a warning after
      // it (Node 22 does for node:sqlite), and a last-line rule reported that.
      const lines = String(result.stderr || "").trim().split(/\r?\n/).filter(Boolean);
      const marked = lines.find((line) => line.startsWith(STARTUP_CHECK_FAILED_PREFIX));
      const reason =
        marked?.slice(STARTUP_CHECK_FAILED_PREFIX.length) ||
        lines.at(-1) ||
        `the check exited with code ${result.status ?? result.signal}`;
      throw new BackupValidationError(
        `Backup database cannot be opened by this version of the app (${reason}). Restoring it would leave the app unable to start.`
      );
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Left for the system to clear; the check's own result stands.
    }
  }
}

// What a backup or restore leaves free on any drive it writes to, so it can
// never fill the drive that holds the database to its last byte.
export const DISK_SPACE_RESERVE_BYTES = 64 * 1024 * 1024;

/**
 * Free bytes available to this user on the drive holding `dir` (or its nearest
 * existing parent, since a backup folder may not exist yet). Null when the
 * platform cannot say, in which case no space check blocks anything.
 */
export function availableBytes(dir, fs = fsDefault) {
  let current = path.resolve(dir);

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }

  try {
    const stats = fs.statfsSync(current);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/**
 * A key that is the same for two folders on the same drive (the volume id of
 * `dir`, or of its nearest existing parent). Null when it cannot be read; the
 * folder is then checked on its own.
 */
export function driveOf(dir, fs = fsDefault) {
  let current = path.resolve(dir);

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }

  try {
    return String(fs.statSync(current).dev);
  } catch {
    return null;
  }
}

function formatMegabytes(bytes) {
  return `${Math.max(1, Math.ceil(bytes / (1024 * 1024))).toLocaleString("en-US")} MB`;
}

/**
 * Throw unless the drive holding `dir` has `neededBytes` free plus the
 * reserve. `purpose` finishes the sentence "There is not enough free disk
 * space ...".
 */
/**
 * Check several needs at once. Needs on the same drive add up: a backup
 * folder and the temp folder on one disk must hold the archive and the test
 * restore together.
 *
 * @param {{ dir: string, bytes: number, purpose: string }[]} needs
 * @param {{ freeBytes?: (dir: string) => number | null, drive?: (dir: string) => string | null }} [options]
 */
export function assertFreeSpaceForAll(needs, { freeBytes = availableBytes, drive = driveOf } = {}) {
  /** @type {Map<string, { dir: string, bytes: number, purposes: string[] }>} */
  const byDrive = new Map();

  for (const need of needs) {
    const key = drive(need.dir) ?? `folder:${path.resolve(need.dir)}`;
    const group = byDrive.get(key) ?? { dir: need.dir, bytes: 0, purposes: [] };
    group.bytes += need.bytes;
    group.purposes.push(need.purpose);
    byDrive.set(key, group);
  }

  for (const group of byDrive.values()) {
    assertFreeSpace({
      dir: group.dir,
      neededBytes: group.bytes,
      purpose: group.purposes.join(" and "),
      freeBytes,
    });
  }
}

export function assertFreeSpace({ dir, neededBytes, purpose, freeBytes = availableBytes }) {
  const free = freeBytes(dir);

  if (free === null || free === undefined || free >= neededBytes + DISK_SPACE_RESERVE_BYTES) {
    return;
  }

  throw new Error(
    `There is not enough free disk space ${purpose}: it needs about ${formatMegabytes(neededBytes)}, ` +
      `plus ${formatMegabytes(DISK_SPACE_RESERVE_BYTES)} kept free, and ${dir} has ${formatMegabytes(free)} free. ` +
      "Free up space or choose another drive. Nothing was changed."
  );
}

// The only names a backup may contain: one database file, the uploads tree,
// and the manifest. Anything else is refused before it is written to disk.
function isBackupLayoutName(name, kind) {
  if (name === BACKUP_MANIFEST_FILENAME) {
    return kind === "file";
  }

  if (name === BACKUP_DATABASE_DIRNAME || name === BACKUP_UPLOADS_DIRNAME) {
    return kind === "directory";
  }

  if (name.startsWith(`${BACKUP_DATABASE_DIRNAME}/`)) {
    return kind === "file" && !name.slice(BACKUP_DATABASE_DIRNAME.length + 1).includes("/");
  }

  return name.startsWith(`${BACKUP_UPLOADS_DIRNAME}/`);
}

/**
 * The production extractor: unpack `archivePath` into the empty folder
 * `destDir`, refusing any name outside the backup layout and stopping before
 * the files would leave less than the reserve free on that drive. Resolves
 * with what it wrote (`files`: name -> { bytes, sha256 }).
 */
export async function extractBackupArchive(archivePath, destDir, { freeBytes = availableBytes } = {}) {
  const free = freeBytes(destDir);
  const maxTotalBytes =
    free === null || free === undefined ? Infinity : Math.max(0, free - DISK_SPACE_RESERVE_BYTES);

  return extractTarGz({ archivePath, destDir, allowName: isBackupLayoutName, maxTotalBytes });
}

const SQLITE_SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"];

/**
 * The uploads tree as archive entries (folders included, so an empty one
 * survives a restore) with its total size. A link or any other special file is
 * refused by name: following it could back up files from outside the uploads
 * folder, and a restore would refuse it anyway.
 */
function collectUploads(uploadsDir, fs) {
  /** @type {ArchiveEntry[]} */
  const entries = [{ name: BACKUP_UPLOADS_DIRNAME, kind: "directory" }];
  let totalBytes = 0;

  const walk = (dir, prefix) => {
    const children = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));

    for (const entry of children) {
      const name = `${prefix}/${entry.name}`;
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        entries.push({ name, kind: "directory" });
        walk(fullPath, name);
      } else if (entry.isFile()) {
        entries.push({ name, kind: "file", sourcePath: fullPath });
        totalBytes += fs.statSync(fullPath).size;
      } else {
        throw new BackupArchiveError(
          `${fullPath} is a link or another special file, not a regular file or folder, so it cannot be backed up. Move it out of the uploads folder and try again.`
        );
      }
    }
  };

  if (fs.existsSync(uploadsDir)) {
    walk(uploadsDir, BACKUP_UPLOADS_DIRNAME);
  }

  return { entries, totalBytes };
}

/**
 * How much a backup of this install will hold, for the free-space checks made
 * before anything is written: the database snapshot (estimateSnapshotBytes)
 * and every upload.
 */
export function measureBackupSources({ databaseFile, uploadsDir, fs = fsDefault }) {
  return {
    databaseBytes: estimateSnapshotBytes(databaseFile, fs),
    uploadsBytes: collectUploads(uploadsDir, fs).totalBytes,
  };
}

/**
 * The size of the snapshot `VACUUM INTO` will write. It copies only the pages
 * in use, packed, so SQLite's own count of them (read through a read-only
 * connection, which sees committed rows still in the write-ahead log) is the
 * size, plus a small margin; a log that has grown with old rewrites would
 * otherwise be counted in full. The database file and its log together are
 * never smaller than the snapshot, so they cap the estimate and stand in for
 * it when the database cannot be read.
 */
function estimateSnapshotBytes(databaseFile, fs) {
  let fileBytes = 0;

  for (const suffix of ["", "-wal"]) {
    if (fs.existsSync(`${databaseFile}${suffix}`)) {
      fileBytes += fs.statSync(`${databaseFile}${suffix}`).size;
    }
  }

  let db = null;

  try {
    db = new DatabaseSync(databaseFile, { readOnly: true });
    const pragma = (name) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0]);
    const pageSize = pragma("page_size");
    const usedPages = pragma("page_count") - pragma("freelist_count");

    if (!Number.isSafeInteger(pageSize) || !Number.isSafeInteger(usedPages) || pageSize <= 0 || usedPages <= 0) {
      return fileBytes;
    }

    const usedBytes = usedPages * pageSize;
    return Math.min(fileBytes, usedBytes + Math.max(Math.ceil(usedBytes / 100), 16 * pageSize));
  } catch {
    return fileBytes;
  } finally {
    db?.close();
  }
}

/**
 * Everything a backup needs before its first byte is written: a consistent
 * snapshot of the database in a private temp folder, the list of entries, and
 * a trailer that writes manifest.json from the files actually archived. Every
 * name is checked here, so a backup that cannot succeed fails before a
 * download starts. On failure it cleans up and throws; on success the caller
 * must call `cleanup()`.
 */
export function prepareBackup({
  databaseFile,
  uploadsDir,
  fs = fsDefault,
  snapshot = snapshotDatabase,
  db = null,
  now = () => new Date(),
  maxManifestBytes = MAX_MANIFEST_BYTES,
}) {
  if (!fs.existsSync(databaseFile)) {
    throw new Error(`Database file not found: ${databaseFile}`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-backup-"));
  const cleanup = () => {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // A temp folder Windows still holds open is left for the OS to clear.
    }
  };

  try {
    const databaseFilename = path.basename(databaseFile);
    const snapshotFile = path.join(workDir, databaseFilename);
    // A consistent SQLite snapshot rather than a raw file copy, so committed
    // rows that still live in the WAL sidecar are never dropped.
    snapshot({ sourceFile: databaseFile, destinationFile: snapshotFile, db, fs });

    const uploads = collectUploads(uploadsDir, fs);
    /** @type {ArchiveEntry[]} */
    const entries = [
      { name: BACKUP_DATABASE_DIRNAME, kind: "directory" },
      { name: `${BACKUP_DATABASE_DIRNAME}/${databaseFilename}`, kind: "file", sourcePath: snapshotFile },
      ...uploads.entries,
    ];
    assertArchiveEntries(entries);

    // A document has its PDF in this backup when the archive holds its name,
    // or holds it in another letter case that this file system resolves to
    // the same file (Windows, macOS), as the app itself would when it opens it.
    // Files only: a folder that happens to carry a document's file name is
    // not its PDF.
    const archivedFiles = entries.filter((entry) => entry.kind === "file");
    const archivedNames = new Set(archivedFiles.map((entry) => entry.name));
    const archivedKeys = new Set(archivedFiles.map((entry) => collisionKey(entry.name)));
    const documentsWithoutFile = listDocumentsWithoutFile(snapshotFile, (name) => {
      const entryName = `${BACKUP_UPLOADS_DIRNAME}/${name}`;
      return (
        archivedNames.has(entryName) ||
        (archivedKeys.has(collisionKey(entryName)) && isFile(path.join(uploadsDir, name), fs))
      );
    });
    const createdAt = now().toISOString();
    const describeManifest = (files) => ({
      formatVersion: BACKUP_FORMAT_VERSION,
      app: "corolla-fix-helper",
      createdAt,
      databaseFilename,
      documentsWithoutFile,
      files,
    });
    const encodeManifest = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");

    // A restore reads the file list whole, so it caps its size (readManifest).
    // Every SHA-256 is 64 characters and no size has more than 16 digits, so
    // this provisional list is at least as long as the real one will be.
    const provisionalBytes = encodeManifest(
      describeManifest(
        entries
          .filter((entry) => entry.kind === "file")
          .map((entry) => ({ path: entry.name, bytes: Number.MAX_SAFE_INTEGER, sha256: "0".repeat(64) }))
      )
    ).length;

    if (provisionalBytes > maxManifestBytes) {
      throw new Error(
        `This backup's file list would be about ${Math.ceil(provisionalBytes / (1024 * 1024))} MB, larger than the ` +
          `${Math.floor(maxManifestBytes / (1024 * 1024))} MB a restore accepts, so it cannot be made as one archive.`
      );
    }

    let manifest = null;

    /** @param {import("./backupArchive.js").InventoryItem[]} inventory @returns {ArchiveEntry[]} */
    const trailer = (inventory) => {
      manifest = describeManifest(inventory.map(({ name, bytes, sha256 }) => ({ path: name, bytes, sha256 })));
      return [{ name: BACKUP_MANIFEST_FILENAME, kind: "file", data: encodeManifest(manifest) }];
    };

    return {
      entries,
      trailer,
      manifest: () => manifest,
      documentsWithoutFile,
      workDir,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Remove an unfinished backup `file` only if it is still the file this run
 * created: same device and file id as `identity` (a `statSync` with
 * `bigint: true`). A sync client or another program may have moved it aside
 * and put its own file at that path, which must survive. Never throws, so a
 * failed removal cannot hide the error that made the run give up; returns a
 * sentence about anything left behind, or null.
 *
 * @param {string} file
 * @param {{ dev: bigint, ino: bigint } | null} identity
 * @param {typeof import("node:fs")} [fs]
 * @returns {string | null}
 */
export function removeOwnFile(file, identity, fs = fsDefault) {
  const leftover = `It is not a usable backup and can be deleted.`;
  let current;

  try {
    // lstat: a symbolic link left at the name is not this run's file.
    current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  } catch (error) {
    return `The unfinished backup ${file} could not be checked (${error.message}), so it was left in place. ${leftover}`;
  }

  if (!current) {
    return null;
  }

  if (!identity || !current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino) {
    return `${file} was replaced by another file while this backup ran, so it was left in place.`;
  }

  try {
    fs.rmSync(file, { force: true });
    return null;
  } catch (error) {
    return `The unfinished backup ${file} could not be removed (${error.message}). ${leftover}`;
  }
}

/**
 * Write a backup archive to `outFile`, which must not exist yet: it is opened
 * exclusively, flushed to disk before it is closed, and removed again if the
 * backup fails (only ever the file this call created; see removeOwnFile).
 * Resolves with `{ outFile, manifest, identity }`, where `identity` lets a
 * caller that later gives up remove the file under the same rule.
 */
export async function createBackupArchive({
  databaseFile,
  uploadsDir,
  outFile,
  fs = fsDefault,
  snapshot = snapshotDatabase,
  db = null,
  now = () => new Date(),
}) {
  const prepared = prepareBackup({ databaseFile, uploadsDir, fs, snapshot, db, now });
  let created = false;
  /** @type {{ dev: bigint, ino: bigint } | null} */
  let identity = null;

  try {
    const output = fs.createWriteStream(outFile, { flags: "wx", flush: true });
    output.once("open", (fd) => {
      created = true;

      try {
        identity = fs.fstatSync(fd, { bigint: true });
      } catch {
        // Without an identity the file is left in place rather than risk
        // removing someone else's (removeOwnFile).
      }
    });

    await writeTarGz({ entries: prepared.entries, output, trailer: prepared.trailer, fs });
    return { outFile, manifest: prepared.manifest(), identity };
  } catch (error) {
    const note = created ? removeOwnFile(outFile, identity, fs) : null;

    if (note && error instanceof Error) {
      error.message = `${error.message} ${note}`;
    }

    throw error;
  } finally {
    prepared.cleanup();
  }
}

/**
 * Prove an existing archive can be restored, without touching any live data.
 *
 * This is the first half of restoreBackup (unpack into a scratch folder, then
 * run the same validation, including every file's SHA-256 against the
 * manifest) and nothing more: it takes no database or uploads path, so it has
 * nothing live to move or overwrite. Resolves with `{ manifest, inventory,
 * documentsWithoutFile }` (manifest is null for an older archive without one);
 * rejects when the file is missing, will not unpack, or fails validation. The
 * scratch folder is always removed.
 */
export async function verifyBackupArchive({
  archivePath,
  fs = fsDefault,
  freeBytes = availableBytes,
  extractArchive = (archive, destDir) => extractBackupArchive(archive, destDir, { freeBytes }),
}) {
  if (!archivePath || !fs.existsSync(archivePath)) {
    throw new Error(`Backup archive not found: ${archivePath}`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-verify-"));

  try {
    const extracted = await extractArchive(archivePath, workDir);
    const { manifest, inventory, documentsWithoutFile } = validateExtractedBackup(workDir, {
      fs,
      files: extracted?.files ?? null,
      freeBytes,
    });

    return { manifest, inventory, documentsWithoutFile };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // A scratch folder under the OS temp directory that could not be removed
      // (Windows can briefly hold a just-closed file) must not turn a finished
      // verification into a failure; the OS clears its temp folder.
    }
  }
}

export function isSameOrInside(parentPath, childPath) {
  const relative = path.relative(path.resolve(parentPath), path.resolve(childPath));
  // Only ".." itself or "../…" steps out: "..backups" is a folder inside.
  const stepsOut = relative === ".." || relative.startsWith(`..${path.sep}`);
  return relative === "" || (!stepsOut && !path.isAbsolute(relative));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Decide every path the restore will use, refusing any that already exists.
 *
 * The restored copies are staged *beside* their live counterparts (same
 * folder, so the same volume) because the swap must be plain renames, and a
 * rename cannot cross volumes; the extracted archive itself sits under the OS
 * temp folder, which may be another drive.
 */
function planRestorePaths({ databaseFile, uploadsDir, slug, fs }) {
  if (isSameOrInside(uploadsDir, databaseFile)) {
    throw new Error(
      `The database file (${databaseFile}) is inside the uploads folder (${uploadsDir}), so restore cannot move one without the other. Point DATABASE_FILE outside UPLOADS_DIR.`
    );
  }

  const snapshotDir = path.join(path.dirname(databaseFile), `pre-restore-${slug}`);
  const plan = {
    snapshotDir,
    snapshotDatabaseFile: path.join(
      snapshotDir,
      BACKUP_DATABASE_DIRNAME,
      path.basename(databaseFile)
    ),
    previousUploadsDir: `${uploadsDir}.pre-restore-${slug}`,
    stagedDatabaseFile: `${databaseFile}.restore-${slug}`,
    stagedUploadsDir: `${uploadsDir}.restore-${slug}`,
    /** @type {Array<{ from: string, to: string, holds: string }>} */
    moves: [],
    // The identity (device + inode) of each staged path this restore made
    // itself: only a path that is still that one is removed when it gives up
    // (one another program created, or put in its place, is never touched).
    /** @type {{ dev: bigint, ino: bigint } | null} */
    stagedDatabaseIdentity: null,
    /** @type {{ dev: bigint, ino: bigint } | null} */
    stagedUploadsIdentity: null,
    stagedDatabaseCreated: false,
    stagedUploadsCreated: false,
    // Each file staging created in the staged uploads folder ("a/b.pdf") with
    // its identity, and each folder it created there: cleanup removes only a
    // file that is still the one it made, and only its own folders once empty.
    /** @type {Map<string, { dev: bigint, ino: bigint }>} */
    stagedUploadFiles: new Map(),
    /** @type {Set<string>} */
    stagedUploadFolders: new Set(),
    // The validated SHA-256 of each staged file, by archive name, and the
    // database's archive name: cleanup deletes a staged file only while it
    // still holds exactly the backup's bytes, so nothing it deletes exists
    // only on disk. (Identity alone is not enough: on Linux a file deleted and
    // saved again usually gets the same inode.)
    /** @type {Map<string, string>} */
    backupSha256: new Map(),
    databaseEntryName: "",
  };

  for (const target of [
    plan.snapshotDir,
    plan.previousUploadsDir,
    plan.stagedDatabaseFile,
    plan.stagedUploadsDir,
  ]) {
    if (fs.existsSync(target)) {
      throw new Error(`Restore target already exists: ${target}. Move it away and try again.`);
    }
  }

  return plan;
}

/**
 * Copy the unpacked uploads into the staged folder one file at a time, each
 * file and folder created new (never over something already there), and
 * record what this restore made so a failed restore removes only that.
 * Links and other special files are not copied (an unpacked backup holds
 * none; the re-check would report one as missing).
 *
 * @param {string} sourceDir
 * @param {string} targetDir
 * @param {{ stagedUploadFiles: Map<string, { dev: bigint, ino: bigint }>, stagedUploadFolders: Set<string> }} plan
 * @param {typeof fsDefault} fs
 * @param {string} [prefix]
 * @returns {void}
 */
function copyUploadsInto(sourceDir, targetDir, plan, fs, prefix = "") {
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const from = path.join(sourceDir, entry.name);
    const to = path.join(targetDir, entry.name);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      fs.mkdirSync(to);
      plan.stagedUploadFolders.add(relative);
      copyUploadsInto(from, to, plan, fs, relative);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      plan.stagedUploadFiles.set(relative, identityOf(to, fs));
    }
  }
}

/**
 * Empty the staged uploads folder of the files staging created there that
 * still hold exactly the backup's bytes (a file another program put at one of
 * those names, in place of one, or wrote into one, is kept), then remove the
 * folders staging created, by name, once empty. Anything else (a sync
 * client's conflict copy, say, or a link) is left with the folders that hold
 * it, and the log says so.
 *
 * @param {{ stagedUploadsDir: string, stagedUploadFiles: Map<string, { dev: bigint, ino: bigint }>, stagedUploadFolders: Set<string>, backupSha256: Map<string, string> }} plan
 * @param {typeof fsDefault} fs
 * @param {(message: string) => void} log
 */
function removeStagedUploads(plan, fs, log) {
  /** @type {string[]} */
  const left = [];

  /**
   * @param {string} dir
   * @param {string} prefix
   * @returns {void}
   */
  const empty = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

      const made = plan.stagedUploadFiles.get(relative);

      if (entry.isDirectory()) {
        empty(full, relative);

        if (plan.stagedUploadFolders.has(relative)) {
          tryRemoveEmptyFolder(full, fs);
        }
      } else if (
        entry.isFile() &&
        made &&
        sameIdentity(fs.lstatSync(full, { bigint: true }), made) &&
        sha256OfFile(full, fs) === plan.backupSha256.get(`${BACKUP_UPLOADS_DIRNAME}/${relative}`)
      ) {
        fs.rmSync(full, { force: true });
      } else {
        left.push(relative);
      }
    }
  };

  empty(plan.stagedUploadsDir, "");
  tryRemoveEmptyFolder(plan.stagedUploadsDir, fs);

  if (left.length > 0) {
    log(
      `${plan.stagedUploadsDir} was left in place: it holds files that are not the restore's unchanged copies of the backup (${left
        .slice(0, 5)
        .join(", ")}${left.length > 5 ? ", …" : ""}).`
    );
  }
}

/**
 * @param {string} dir
 * @param {{ rmdirSync: (dir: string) => void }} fs
 */
function tryRemoveEmptyFolder(dir, fs) {
  try {
    // rmdirSync removes only an empty folder.
    fs.rmdirSync(dir);
  } catch {
    // Not empty (or gone): leave it.
  }
}

/**
 * The device and inode of a path this restore just created, read without
 * following links.
 *
 * @param {string} target
 * @param {typeof fsDefault} fs
 */
function identityOf(target, fs) {
  const stats = fs.lstatSync(target, { bigint: true });
  return { dev: stats.dev, ino: stats.ino };
}

/**
 * @param {{ dev: bigint, ino: bigint }} stats
 * @param {{ dev: bigint, ino: bigint }} identity
 */
function sameIdentity(stats, identity) {
  return stats.dev === identity.dev && stats.ino === identity.ino;
}

/**
 * Copy the validated backup beside the live data and list the renames that
 * swap it in. Only copies into new paths, so a failure here changes nothing
 * live.
 */
function stageRestoredData({ plan, source, workDir, unpacked, databaseFile, uploadsDir, fs }) {
  plan.backupSha256 = new Map([...unpacked].map(([name, entry]) => [name, entry.sha256]));
  plan.databaseEntryName = path.relative(workDir, source.databaseFile).split(path.sep).join("/");
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });
  // Both copies go to paths that must not exist (COPYFILE_EXCL, and a folder
  // made without `recursive`): if another program took a name since the
  // plan was made, the restore stops instead of merging into, and later
  // removing, that program's files.
  fs.copyFileSync(source.databaseFile, plan.stagedDatabaseFile, fs.constants.COPYFILE_EXCL);
  plan.stagedDatabaseCreated = true;
  plan.stagedDatabaseIdentity = identityOf(plan.stagedDatabaseFile, fs);
  // The uploads folder's parent may not exist yet (a fresh install, another drive).
  fs.mkdirSync(path.dirname(plan.stagedUploadsDir), { recursive: true });
  fs.mkdirSync(plan.stagedUploadsDir);
  plan.stagedUploadsCreated = true;
  plan.stagedUploadsIdentity = identityOf(plan.stagedUploadsDir, fs);

  copyUploadsInto(source.uploadsDir, plan.stagedUploadsDir, plan, fs);

  // Uploads go first. On Windows a PDF held open by a viewer makes the folder
  // rename fail (the whole rename is refused, nothing moves), and failing on
  // the very first move means the live install has not changed at all.
  if (fs.existsSync(uploadsDir)) {
    plan.moves.push({ from: uploadsDir, to: plan.previousUploadsDir, holds: "previous" });
  }

  plan.moves.push({ from: plan.stagedUploadsDir, to: uploadsDir, holds: "restored" });

  // The database moves together with its -wal/-shm/-journal sidecars: after an
  // unclean stop, committed rows can exist only in the -wal file, and a .db
  // separated from its WAL silently loses them.
  const liveDatabaseParts = ["", ...SQLITE_SIDECAR_SUFFIXES].filter((suffix) =>
    fs.existsSync(`${databaseFile}${suffix}`)
  );

  if (liveDatabaseParts.length > 0) {
    fs.mkdirSync(path.dirname(plan.snapshotDatabaseFile), { recursive: true });
  }

  for (const suffix of liveDatabaseParts) {
    plan.moves.push({
      from: `${databaseFile}${suffix}`,
      to: `${plan.snapshotDatabaseFile}${suffix}`,
      holds: "previous",
    });
  }

  plan.moves.push({ from: plan.stagedDatabaseFile, to: databaseFile, holds: "restored" });
}

/**
 * Check the copy staged beside the live data against what was unpacked and
 * checked, file by file, just before the swap: the staged copy is what gets
 * installed, and another program (a sync client, say) can touch it after the
 * archive's own check. What remains is the moment between this check and the
 * renames.
 */
function assertStagedCopyMatches({ plan, source, workDir, unpacked, fs }) {
  // Exactly what is staged: the database file and the uploads. Not the
  // manifest, and not the -wal/-shm files that opening the unpacked database
  // read-only can leave beside it.
  const databaseName = path.relative(workDir, source.databaseFile).split(path.sep).join("/");
  const expected = new Map(
    [...unpacked].filter(([name]) => name === databaseName || name.startsWith(`${BACKUP_UPLOADS_DIRNAME}/`))
  );
  // The folder itself must be a real folder: a link to the unpacked copy
  // would show every expected file and then point at a deleted temp folder.
  const stagedRoot = fs.lstatSync(plan.stagedUploadsDir, { throwIfNoEntry: false });
  const staged = stagedRoot?.isDirectory()
    ? hashExtractedTree(plan.stagedUploadsDir, fs, BACKUP_UPLOADS_DIRNAME)
    : new Map([[`${BACKUP_UPLOADS_DIRNAME}/`, NOT_A_REGULAR_FILE]]);
  const stagedDatabase = fs.lstatSync(plan.stagedDatabaseFile, { throwIfNoEntry: false });
  staged.set(
    databaseName,
    stagedDatabase?.isFile()
      ? { bytes: stagedDatabase.size, sha256: sha256OfFile(plan.stagedDatabaseFile, fs) }
      : NOT_A_REGULAR_FILE
  );
  const differing = [...new Set([...expected.keys(), ...staged.keys()])].filter((name) => {
    const want = expected.get(name);
    const got = staged.get(name);
    return !want || !got || want.bytes !== got.bytes || want.sha256 !== got.sha256;
  });

  if (differing.length > 0) {
    const shown = differing.slice(0, 3).join(", ") + (differing.length > 3 ? `, and ${differing.length - 3} more` : "");
    throw new BackupValidationError(
      `The copy of the backup made beside your data changed while the restore ran (${shown}): another program, such as a sync client, may be working in that folder. Nothing was changed. Pause that program and run the restore again.`
    );
  }
}

// Whether a process with this id is still running. EPERM means it exists but
// belongs to another user.
function processIsRunning(pid) {
  if (pid === process.pid) {
    return true;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "EPERM");
  }
}

// What the restore lock says about the restore holding it: the process and
// time, when this app wrote it. Null when the lock is gone.
function readRestoreLock(lockFile, fs) {
  let text;

  try {
    text = fs.readFileSync(lockFile, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }

    return { pid: null, startedAt: null };
  }

  try {
    const held = JSON.parse(text);

    if (Number.isSafeInteger(held?.pid) && held.pid > 0 && typeof held.startedAt === "string") {
      return { pid: held.pid, startedAt: held.startedAt };
    }
  } catch {
    // Not a lock this app finished writing; reported by the caller.
  }

  return { pid: null, startedAt: null };
}

// Why a restore cannot take the lock, and what to do about it.
function heldLockMessage(lockFile, held) {
  if (held.pid === null) {
    return `${lockFile} exists but does not say which restore made it (one may have stopped while taking it), so it was left alone. If no restore is running, delete it and try again.`;
  }

  if (processIsRunning(held.pid)) {
    return `Another restore is running on this install (process ${held.pid}, started ${held.startedAt}). Wait for it to finish. If none is running, delete ${lockFile} and try again.`;
  }

  return `A restore started ${held.startedAt} (process ${held.pid}) is no longer running and did not finish, so it left ${lockFile}. Before restoring again, check your data as "If a restore fails" in docs/backup-restore.md describes, then delete that file and run the restore again.`;
}

/**
 * One restore at a time per install: two interleaved swaps could leave one
 * restore's database with the other's uploads. The lock is a file beside the
 * database, created only if absent, and only the restore that made it ever
 * removes it. A lock left by a restore that stopped (a crash or a power cut)
 * is reported, not taken over: removing it automatically could remove a lock
 * another restore has just taken, and the data that restore left needs a look
 * first. Returns a function that releases the lock and returns a note when it
 * could not.
 */
function acquireRestoreLock(databaseFile, { fs, now }) {
  const lockFile = `${databaseFile}.restore-lock`;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  let fd;

  // A second try only when the lock disappeared between the two steps (its
  // restore finished): nothing here ever removes a lock it did not make.
  for (let attempt = 1; fd === undefined; attempt += 1) {
    try {
      fd = fs.openSync(lockFile, "wx");
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) {
        throw error;
      }

      const held = readRestoreLock(lockFile, fs);

      if (held || attempt >= 2) {
        throw new Error(heldLockMessage(lockFile, held ?? { pid: null, startedAt: null }), { cause: error });
      }
    }
  }

  let identity = null;

  try {
    identity = fs.fstatSync(fd, { bigint: true });
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: now().toISOString() }));
  } catch (error) {
    try {
      fs.closeSync(fd);
    } catch {
      // Closing is best effort here; the write error is the one reported.
    }

    // An empty lock would stop the next restore for no reason: remove the
    // file this restore just made, and only that one.
    // Locks are only ever removed by the restore that made them, so even
    // with no identity to compare (fstat failed), the file at this name is
    // still the one this restore just created.
    const current = fs.lstatSync(lockFile, { bigint: true, throwIfNoEntry: false });

    if (current && (!identity || (current.dev === identity.dev && current.ino === identity.ino))) {
      fs.rmSync(lockFile, { force: true });
    }

    throw error;
  }

  fs.closeSync(fd);

  return () => {
    try {
      const current = fs.lstatSync(lockFile, { bigint: true, throwIfNoEntry: false });

      if (current && current.dev === identity.dev && current.ino === identity.ino) {
        fs.rmSync(lockFile);
      }

      return null;
    } catch (error) {
      return `The restore lock ${lockFile} could not be removed (${errorMessage(error)}). Delete it before the next restore.`;
    }
  };
}

function applyMoves(moves, fs) {
  const completed = [];

  try {
    for (const move of moves) {
      // Every destination was empty when the restore was planned; a rename
      // would silently replace anything that has appeared there since (an app
      // left running recreating its database, say), so that stops the swap.
      if (fs.lstatSync(move.to, { throwIfNoEntry: false })) {
        throw new Error(
          `${move.to} appeared while the restore was moving files into place, so it was not replaced. Another program may be using these folders; stop it (and the app) before restoring.`
        );
      }

      fs.renameSync(move.from, move.to);
      completed.push(move);
    }

    return { completed, error: null };
  } catch (error) {
    return { completed, error };
  }
}

/**
 * Undo completed moves, newest first, by renaming each item back. Never
 * deletes or overwrites anything: a move whose original path is occupied, or
 * whose rename back fails, is left where it is and reported.
 */
function undoMoves(completed, fs) {
  const unrestoredMoves = [];
  const rollbackErrors = [];

  // lstat, not existsSync: a link to nothing is still something in the way.
  const occupied = (target) => {
    try {
      return Boolean(fs.lstatSync(target, { throwIfNoEntry: false }));
    } catch {
      return true;
    }
  };

  for (const move of [...completed].reverse()) {
    try {
      if (occupied(move.from)) {
        throw new Error(`Cannot move ${move.to} back: ${move.from} is in the way.`);
      }

      fs.renameSync(move.to, move.from);
    } catch (error) {
      rollbackErrors.push(error);
      // The CLI's recovery steps need to know whether the path is taken.
      unrestoredMoves.unshift({ ...move, occupied: occupied(move.from) });
    }
  }

  return { unrestoredMoves, rollbackErrors };
}

/**
 * Remove what a failed restore created and no longer needs: the staged copies
 * of the backup (never the owner's data — "previous" moves only ever go to the
 * pre-restore paths) and the pre-restore folder if it is empty. Best effort: a
 * cleanup failure is logged and never replaces the restore's real outcome.
 */
function discardUnusedRestorePaths(plan, fs, log) {
  const owned = [
    {
      stagedPath: plan.stagedDatabaseFile,
      identity: plan.stagedDatabaseIdentity,
      created: plan.stagedDatabaseCreated,
      remove: () => {
        // Only while it still holds the backup's bytes (see backupSha256).
        if (sha256OfFile(plan.stagedDatabaseFile, fs) !== plan.backupSha256.get(plan.databaseEntryName)) {
          log(`${plan.stagedDatabaseFile} no longer holds the backup's database (another program changed it), so it was left as it is.`);
          return;
        }

        fs.rmSync(plan.stagedDatabaseFile, { force: true });
      },
    },
    {
      stagedPath: plan.stagedUploadsDir,
      identity: plan.stagedUploadsIdentity,
      created: plan.stagedUploadsCreated,
      remove: () => removeStagedUploads(plan, fs, log),
    },
  ];

  for (const { stagedPath, identity, created, remove } of owned) {
    try {
      const current = fs.lstatSync(stagedPath, { bigint: true, throwIfNoEntry: false });

      if (!current) {
        continue;
      }

      if (!identity) {
        if (created) {
          log(`${stagedPath} was left in place: the restore could not confirm it is the copy it made. Delete it if nothing else uses it.`);
        }

        continue;
      }

      // Renames keep a path's identity, so a staged copy the rollback moved
      // back is still this restore's own; something put in its place is not.
      if (current.dev !== identity.dev || current.ino !== identity.ino) {
        log(
          `${stagedPath} is not the copy this restore made (another program replaced it), so it was left as it is.`
        );
        continue;
      }

      remove();
    } catch (error) {
      log(`Could not remove the staged copy ${stagedPath}: ${errorMessage(error)}`);
    }
  }

  // rmdirSync only removes an empty folder, so this cannot delete data.
  for (const dir of [path.dirname(plan.snapshotDatabaseFile), plan.snapshotDir]) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // Missing or not empty: either way, leave it.
    }
  }
}

/**
 * Restore a backup archive into the configured database file and uploads dir.
 *
 * Steps: extract -> validate -> copy the backup beside the live data -> swap
 * with renames. The live uploads folder is renamed aside to
 * `<uploadsDir>.pre-restore-<timestamp>` and the live database (with any
 * sidecars) into `pre-restore-<timestamp>/database/` next to it, then the
 * staged copies are renamed into place. No step deletes or overwrites live
 * data; on failure every completed rename is undone by renaming back.
 *
 * Before anything is staged it checks that the drive holding the live data
 * has room for a second copy of the backup beside it (the temp drive is
 * checked as the archive is unpacked), so a full disk fails before any change.
 *
 * Resolves on success with `{ databaseFile, uploadsDir, snapshotDir,
 * previousUploadsDir, manifest, inventory, documentsWithoutFile }`; the two
 * previous-data paths are null when there was nothing to move aside or
 * keepSnapshot is false. `inventory.state` is "verified" when every file
 * matched the manifest's SHA-256 list, "not_listed" for an older archive
 * without one. Rejects only with a RestoreError whose `outcome` is one of
 * RESTORE_OUTCOMES.
 *
 * IMPORTANT: run it only with the server stopped. Restarting afterward is not
 * a substitute: a running server keeps its handle on the database file. On
 * Windows that makes the move fail (rolled_back). On POSIX the move succeeds,
 * and every later write lands in the moved-aside previous database.
 */
export async function restoreBackup({
  archivePath,
  databaseFile,
  uploadsDir,
  fs = fsDefault,
  freeBytes = availableBytes,
  drive = driveOf,
  extractArchive = (archive, destDir) => extractBackupArchive(archive, destDir, { freeBytes }),
  now = () => new Date(),
  keepSnapshot = true,
  logger = null,
}) {
  const log = (message) => {
    if (logger && typeof logger.log === "function") {
      logger.log(message);
    }
  };

  // "<uploads>.restore-…" is built by appending to the path, so a trailing
  // separator ("C:\cfh\uploads\" from server/.env) would put it INSIDE the
  // uploads folder, and the swap would then move the folder into itself.
  if (typeof databaseFile === "string" && databaseFile) {
    databaseFile = path.resolve(databaseFile);
  }

  if (typeof uploadsDir === "string" && uploadsDir) {
    uploadsDir = path.resolve(uploadsDir);
  }

  const live = { databaseFile, uploadsDir };
  const failedBeforeChange = (error) =>
    new RestoreError(errorMessage(error), {
      outcome: RESTORE_OUTCOMES.FAILED_BEFORE_CHANGE,
      cause: error,
      ...live,
    });

  if (!archivePath) {
    throw failedBeforeChange(new Error("A backup archive path is required."));
  }

  if (!fs.existsSync(archivePath)) {
    throw failedBeforeChange(new Error(`Backup archive not found: ${archivePath}`));
  }

  let releaseLock;

  try {
    releaseLock = acquireRestoreLock(databaseFile, { fs, now });
  } catch (error) {
    throw failedBeforeChange(error);
  }

  let workDir = null;
  let plan = null;
  let manifest;
  let inventory;
  let documentsWithoutFile;

  try {
    // Phase 1: everything that can fail without touching live data.
    try {
      workDir = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-restore-"));
      log(`Extracting ${archivePath} ...`);
      const extracted = await extractArchive(archivePath, workDir);
      // One record of what was unpacked, used both to validate it and to
      // check the staged copy against: hashing it again after staging would
      // accept a file changed in between.
      const unpacked = extracted?.files ?? hashExtractedTree(workDir, fs);

      const source = validateExtractedBackup(workDir, { fs, files: unpacked, freeBytes });
      ({ manifest, inventory, documentsWithoutFile } = source);
      log(
        inventory.state === "verified"
          ? `Backup archive validated: the database passed its integrity check and this version of the app started on a copy of it, and all ${inventory.files.toLocaleString("en-US")} files matched their recorded SHA-256.`
          : "Backup archive validated: the database passed its integrity check and this version of the app started on a copy of it. This older backup has no file list, so its files were not checked one by one."
      );

      // The copy is staged beside the live data before the swap: the
      // database copy beside the database, the uploads copy beside the
      // uploads folder (the same drive, usually, and then they add up).
      const stagedDatabaseBytes = fs.statSync(source.databaseFile).size;
      assertFreeSpaceForAll(
        [
          {
            dir: path.dirname(path.resolve(databaseFile)),
            bytes: stagedDatabaseBytes,
            purpose: "to copy the backup's database beside your current one",
          },
          {
            dir: path.dirname(path.resolve(uploadsDir)),
            bytes: Math.max(0, inventory.bytes - stagedDatabaseBytes),
            purpose: "to copy the backup's uploads beside your current ones",
          },
        ],
        { freeBytes, drive }
      );

      plan = planRestorePaths({ databaseFile, uploadsDir, slug: timestampSlug(now()), fs });
      stageRestoredData({ plan, source, workDir, unpacked, databaseFile, uploadsDir, fs });
      assertStagedCopyMatches({
        plan,
        source,
        workDir,
        unpacked,
        fs,
      });
      log("Backup copied beside the current data and checked file by file.");
    } catch (error) {
      if (plan) {
        discardUnusedRestorePaths(plan, fs, log);
      }

      throw failedBeforeChange(error);
    }

    // Phase 2: the swap, made only of renames.
    const { completed, error: swapError } = applyMoves(plan.moves, fs);

    if (!swapError) {
      const movedAside = (holdsPath) =>
        plan.moves.some((move) => move.holds === "previous" && isSameOrInside(holdsPath, move.to));
      const result = {
        ...live,
        snapshotDir: movedAside(plan.snapshotDir) ? plan.snapshotDir : null,
        previousUploadsDir: movedAside(plan.previousUploadsDir) ? plan.previousUploadsDir : null,
        manifest,
        inventory,
        documentsWithoutFile,
      };

      if (result.snapshotDir) {
        log(`Previous database moved to ${result.snapshotDir}`);
      }

      if (result.previousUploadsDir) {
        log(`Previous uploads moved to ${result.previousUploadsDir}`);
      }

      log("Restore complete.");

      if (!keepSnapshot) {
        // Success path only, and only because the caller asked for it. The
        // restore already succeeded, so a cleanup failure is logged, and the
        // path stays in the result because the folder is still there.
        for (const key of ["snapshotDir", "previousUploadsDir"]) {
          if (result[key]) {
            try {
              fs.rmSync(result[key], { recursive: true, force: true });
              result[key] = null;
            } catch (error) {
              log(`Could not remove ${result[key]}: ${errorMessage(error)}`);
            }
          }
        }
      }

      return result;
    }

    if (completed.length === 0) {
      log("Restore failed before anything was moved; nothing was changed.");
      discardUnusedRestorePaths(plan, fs, log);
      throw failedBeforeChange(swapError);
    }

    log("Restore failed partway; moving the previous data back.");
    const { unrestoredMoves, rollbackErrors } = undoMoves(completed, fs);

    if (unrestoredMoves.length === 0) {
      discardUnusedRestorePaths(plan, fs, log);
      log("Rollback complete: the previous data is back in place.");
      throw new RestoreError(errorMessage(swapError), {
        outcome: RESTORE_OUTCOMES.ROLLED_BACK,
        cause: swapError,
        ...live,
      });
    }

    log("Rollback failed. Nothing was deleted; see the recovery steps.");
    const stillAside = (holdsPath) =>
      unrestoredMoves.some(
        (move) => move.holds === "previous" && isSameOrInside(holdsPath, move.to)
      );

    throw new RestoreError(errorMessage(swapError), {
      outcome: RESTORE_OUTCOMES.ROLLBACK_FAILED,
      cause: swapError,
      ...live,
      snapshotDir: stillAside(plan.snapshotDir) ? plan.snapshotDir : null,
      previousUploadsDir: stillAside(plan.previousUploadsDir) ? plan.previousUploadsDir : null,
      unrestoredMoves,
      rollbackErrors,
    });
  } finally {
    if (workDir) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch (error) {
        log(`Could not remove the temporary folder ${workDir}: ${errorMessage(error)}`);
      }
    }

    const note = releaseLock();

    if (note) {
      log(note);
    }
  }
}
