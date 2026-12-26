// The backup archive format, written and read in-process: a standard POSIX
// (pax) tar stream compressed with gzip, i.e. a `.tar.gz` that GNU tar
// and Python's tarfile open (docs/backup-restore.md lists what was checked).
//
// Why not the system tar? Windows' bundled tar.exe (bsdtar/libarchive 3.8.9)
// routes file names through the legacy ANSI code page. A name holding a
// character that code page cannot represent, even by best fit (✓, ❗, U+FE0F,
// Ж, 漢, any emoji), crashes it with an access violation (exit 3221225477)
// when archiving and makes it skip the entry (exit 1) when extracting. No tar
// option avoids it, and which names break depends on the machine's language
// settings. Four real uploaded PDFs carry "❗️", so no backup of the real
// library could be made. Here every name is stored as UTF-8 in a pax `path`
// record, and the bytes never pass through a code page.
//
// Reading is deliberately strict, because a restore writes whatever the
// archive names: only regular files and folders, only portable relative names
// (no `..`, no absolute or drive paths, no backslashes, nothing Windows would
// silently rename or treat as a device or an alternate data stream), no name
// twice (even in another letter case), every header checksum verified, the
// data complete, an end-of-archive marker present, nothing after it, and no
// file ever overwritten (`wx`). A failure throws BackupArchiveError.

import fsDefault from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

export class BackupArchiveError extends Error {
  /** @param {string} message @param {{ cause?: unknown }} [options] */
  constructor(message, options) {
    super(message, options);
    this.name = "BackupArchiveError";
  }
}

const BLOCK = 512;
const READ_CHUNK = 1024 * 1024;
// The largest size the 12-byte ustar field holds in octal (8 GiB - 1); a
// larger file is described by a pax `size` record instead.
const MAX_OCTAL_SIZE = 0o77777777777;
// pax and GNU long-name blocks are metadata, never file data: cap them so a
// hostile archive cannot make the reader buffer gigabytes.
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_NAME_BYTES = 4096;

// DEL (U+007F) is not here: Windows allows it in a file name and the upload
// sanitizer keeps it, so refusing it would block every backup holding one.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f]/;
const WINDOWS_FORBIDDEN = /[<>:"|?*]/;
// Device names Windows reserves in every folder, with or without an extension.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

const describe = (name) => JSON.stringify(name);

/**
 * Throw BackupArchiveError unless `name` is a relative archive path that
 * extracts to exactly that file on Windows, the app's platform. The writer
 * applies the same rule, so a backup never holds a name a restore on Windows
 * refuses. Linux and macOS allow every name this accepts except a part over
 * 255 UTF-8 bytes (Windows counts 255 UTF-16 units, so 100 Han characters fit
 * there and not here); extractTarGz refuses those by name on those systems.
 *
 * @param {string} name
 */
export function assertPortableEntryName(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw new BackupArchiveError("An entry in the backup has an empty name.");
  }

  if (CONTROL_CHARACTERS.test(name)) {
    throw new BackupArchiveError(`The backup entry ${describe(name)} contains a control character.`);
  }

  if (name.includes("\\")) {
    throw new BackupArchiveError(`The backup entry ${describe(name)} uses a backslash in its path.`);
  }

  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    throw new BackupArchiveError(`The backup entry ${describe(name)} is an absolute path.`);
  }

  if (Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES) {
    throw new BackupArchiveError(`The backup entry name starting ${describe(name.slice(0, 80))} is too long.`);
  }

  for (const segment of name.split("/")) {
    if (segment === "") {
      throw new BackupArchiveError(`The backup entry ${describe(name)} has an empty folder name in its path.`);
    }

    if (segment === "." || segment === "..") {
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} has an unsafe "${segment}" in its path: it could point outside the restore folder.`
      );
    }

    if (WINDOWS_FORBIDDEN.test(segment)) {
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} contains a character that is not allowed in Windows file names (< > : " | ? *).`
      );
    }

    // NTFS caps one part of a path at 255 UTF-16 units, so no file on this
    // app's Windows install can have a longer one; refusing it here turns a
    // raw "no such file" mid-restore into a clear reason.
    if (segment.length > 255) {
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} has a part longer than 255 characters, which Windows cannot create.`
      );
    }

    if (/[. ]$/.test(segment)) {
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} has a part that would end with a dot or a space, which Windows removes.`
      );
    }

    if (WINDOWS_RESERVED.test(segment)) {
      throw new BackupArchiveError(`The backup entry ${describe(name)} uses a device name that Windows keeps reserved.`);
    }

    if (looksLikeWindowsShortName(segment)) {
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} has a part shaped like a Windows short name (such as PROGRA~1), which can point at a different file or folder on Windows.`
      );
    }
  }
}

// An 8.3 alias: a stem of at most eight characters ending in "~" and a number
// (the stem may hold other tildes: "abc~de-more" becomes "ABC~DE~1"), then an
// optional extension of up to three. Windows resolves it to whatever long
// name it stands for, so an archive could reach into a folder it never names.
// Names this app gives uploads are always longer than eight characters.
// A space or any of + , ; = [ ] cannot appear in one, so "A B~1.pdf" is a
// long name in its own right.
function looksLikeWindowsShortName(segment) {
  const match = /^([^.]+?)(\.[^.]{1,3})?$/.exec(segment);
  return (
    match !== null && match[1].length <= 8 && /~[0-9]+$/.test(match[1]) && !/[ +,;=[\]]/.test(segment)
  );
}

// Names are compared the way a case-insensitive file system would see them,
// so "a.pdf" and "A.PDF" cannot both be written. NTFS upper-cases each
// character through its own table, so the Greek "σ" and final "ς" (both "Σ")
// are one name there; macOS also ignores Unicode normalization. Folding to
// lower case and then upper-casing each character on its own (keeping one
// that would turn into two, as "ß" would) covers both. It can refuse a pair
// NTFS would keep apart, never the other way round.
export function collisionKey(name) {
  let key = "";

  for (const character of name.normalize("NFC").toLowerCase()) {
    const upper = character.toUpperCase();
    key += [...upper].length === 1 ? upper : character;
  }

  return key;
}

// ---------------------------------------------------------------- writing

function octalField(value, width) {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function asciiFallbackName(name, isDirectory) {
  // The pax `path` record carries the real name; this is only what a reader
  // without pax support would see.
  const ascii = name.replace(/[^\x20-\x7e]/g, "_");
  const limit = isDirectory ? 99 : 100;
  const clipped = Buffer.byteLength(ascii) > limit ? ascii.slice(ascii.length - limit) : ascii;
  return isDirectory ? `${clipped}/` : clipped;
}

function ustarHeader({ name, size, type, mtime, mode }) {
  const header = Buffer.alloc(BLOCK, 0);
  header.write(name, 0, 100, "utf8");
  header.write(octalField(mode, 8), 100, "ascii");
  header.write(octalField(0, 8), 108, "ascii");
  header.write(octalField(0, 8), 116, "ascii");
  header.write(octalField(size, 12), 124, "ascii");
  header.write(octalField(mtime, 12), 136, "ascii");
  header.write(type, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  header.fill(0x20, 148, 156);
  let sum = 0;

  for (const byte of header) {
    sum += byte;
  }

  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  const bodyBytes = Buffer.byteLength(body, "utf8");
  let length = bodyBytes + String(bodyBytes).length;

  // The length counts its own digits: settle the fixed point.
  while (String(length).length + bodyBytes !== length) {
    length = String(length).length + bodyBytes;
  }

  return Buffer.from(`${length}${body}`, "utf8");
}

const padding = (size) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK, 0);

function headerBlocks(name, { size, isDirectory, mtime }) {
  const fullName = isDirectory ? `${name}/` : name;
  const needsPathRecord = !/^[\x20-\x7e]*$/.test(fullName) || Buffer.byteLength(fullName) > 100;
  const needsSizeRecord = size > MAX_OCTAL_SIZE;
  const blocks = [];

  if (needsPathRecord || needsSizeRecord) {
    const records = [];

    if (needsPathRecord) {
      records.push(paxRecord("path", fullName));
    }

    if (needsSizeRecord) {
      records.push(paxRecord("size", String(size)));
    }

    const body = Buffer.concat(records);
    const paxName = `PaxHeader/${asciiFallbackName(name.split("/").pop() || "entry", false)}`.slice(0, 100);
    blocks.push(ustarHeader({ name: paxName, size: body.length, type: "x", mtime, mode: 0o644 }), body, padding(body.length));
  }

  blocks.push(
    ustarHeader({
      name: asciiFallbackName(name, isDirectory),
      size: needsSizeRecord ? 0 : size,
      type: isDirectory ? "5" : "0",
      mtime,
      mode: isDirectory ? 0o755 : 0o644,
    })
  );
  return blocks;
}

async function* fileBlocks(entry, inventory, fs) {
  const hash = createHash("sha256");
  let size;
  let mtime;

  if (entry.data) {
    size = entry.data.length;
    mtime = Math.floor(Date.now() / 1000);
    yield* headerBlocks(entry.name, { size, isDirectory: false, mtime });
    hash.update(entry.data);

    if (size > 0) {
      yield entry.data;
    }
  } else {
    let handle;

    try {
      handle = await fs.promises.open(entry.sourcePath, "r");
    } catch (error) {
      throw new BackupArchiveError(
        `Could not read ${entry.name} for the backup: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      );
    }

    try {
      const stat = await handle.stat();
      size = stat.size;
      mtime = Math.floor(stat.mtimeMs / 1000);
      yield* headerBlocks(entry.name, { size, isDirectory: false, mtime });
      let remaining = size;

      while (remaining > 0) {
        const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK, remaining));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);

        if (bytesRead === 0) {
          throw new BackupArchiveError(
            `${entry.name} got shorter while it was being backed up. Run the backup again.`
          );
        }

        const data = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
        hash.update(data);
        remaining -= bytesRead;
        yield data;
      }

      const { bytesRead: extra } = await handle.read(Buffer.alloc(1), 0, 1, null);

      if (extra > 0) {
        throw new BackupArchiveError(
          `${entry.name} got longer while it was being backed up. Run the backup again.`
        );
      }

      // A rewrite of the same length mid-read would leave old and new bytes
      // mixed in the archive, with a SHA-256 of that mix. Its modification
      // time gives it away (a rewrite that also restores the time does not).
      const after = await handle.stat();

      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
        throw new BackupArchiveError(
          `${entry.name} was changed while it was being backed up. Run the backup again.`
        );
      }
    } finally {
      await handle.close();
    }
  }

  const pad = padding(size);

  if (pad.length > 0) {
    yield pad;
  }

  inventory.push({ name: entry.name, bytes: size, sha256: hash.digest("hex") });
}

/**
 * @typedef {{ name: string, kind: "directory" }
 *   | { name: string, kind: "file", sourcePath: string, data?: undefined }
 *   | { name: string, kind: "file", data: Buffer, sourcePath?: undefined }} ArchiveEntry
 * @typedef {{ name: string, bytes: number, sha256: string }} InventoryItem
 */

/**
 * Record `name` and every folder above it, keyed the way a case-insensitive
 * file system sees them, and throw if the archive spells one path two ways
 * (Windows would merge "Photos" and "photos" into one folder, so every
 * checksum would still pass), uses a path as both a file and a folder, or
 * repeats a file. A folder listed twice under the same spelling is harmless
 * (it is only created once) and is accepted.
 *
 * @param {string} name
 * @param {"file" | "directory"} kind
 * @param {Map<string, { spelling: string, kind: "file" | "directory" }>} seen
 */
function registerPath(name, kind, seen) {
  const parts = name.split("/");

  for (let index = 1; index <= parts.length; index += 1) {
    const prefix = parts.slice(0, index).join("/");
    const isEntry = index === parts.length;
    const prefixKind = isEntry ? kind : "directory";
    const key = collisionKey(prefix);
    const previous = seen.get(key);

    if (!previous) {
      seen.set(key, { spelling: prefix, kind: prefixKind });
      continue;
    }

    if (previous.kind !== prefixKind) {
      throw new BackupArchiveError(`${describe(prefix)} is both a file and a folder in the backup.`);
    }

    if (isEntry && kind === "file") {
      const how = previous.spelling === prefix ? "" : ` (also as ${describe(previous.spelling)}, which differs only in letter case or Unicode form)`;
      throw new BackupArchiveError(`${describe(prefix)} appears more than once in the backup${how}.`);
    }

    if (previous.spelling !== prefix) {
      throw new BackupArchiveError(
        `The folders ${describe(previous.spelling)} and ${describe(prefix)} in the backup differ only in letter case or Unicode form. Windows treats them as one folder, so a restore would merge them.`
      );
    }
  }
}

function registerName(entry, seen) {
  assertPortableEntryName(entry.name);
  registerPath(entry.name, entry.kind, seen);
}

// Limits a restore applies (extractTarGz) and the writer honours before it
// starts (assertArchiveEntries), so a backup this app makes is never one a
// restore refuses. Entries are tar headers of any kind; overhead is every byte
// read that does not become file content (header blocks, metadata, skipped
// folder data, block padding, and everything from the end marker on). A real
// backup holds about 1,450 entries and 2 MB of overhead.
export const ARCHIVE_MAX_ENTRIES = 1_000_000;
export const ARCHIVE_MAX_OVERHEAD_BYTES = 1024 * 1024 * 1024;

// Room for the trailer (manifest.json: two headers, a pax block, and its
// padding) and the two zero blocks that end the archive.
const TRAILER_RESERVE = { entries: 2, bytes: 6 * BLOCK };

/**
 * An upper bound on what extraction counts for `entries` plus a trailer: at
 * most two headers each (a pax header when the name needs one, or when a file
 * turns out to be over 8 GiB), the pax records, `path` and `size` with their
 * framing, rounded up to whole blocks, and under one block of padding after
 * the file's data.
 *
 * @param {ArchiveEntry[]} entries
 * @returns {{ entries: number, bytes: number }}
 */
export function archiveOverheadBound(entries) {
  let count = TRAILER_RESERVE.entries;
  let bytes = TRAILER_RESERVE.bytes;

  for (const entry of entries) {
    const fullName = entry.kind === "directory" ? `${entry.name}/` : entry.name;
    count += 2;
    bytes += 3 * BLOCK + Math.ceil((Buffer.byteLength(fullName, "utf8") + 64) / BLOCK) * BLOCK;
  }

  return { entries: count, bytes };
}

function checkEntries(entries, { maxEntries = ARCHIVE_MAX_ENTRIES, maxOverheadBytes = ARCHIVE_MAX_OVERHEAD_BYTES } = {}) {
  const seen = new Map();

  for (const entry of entries) {
    registerName(entry, seen);
  }

  const bound = archiveOverheadBound(entries);

  if (bound.entries > maxEntries || bound.bytes > maxOverheadBytes) {
    throw new BackupArchiveError(
      `This backup would hold ${entries.length.toLocaleString("en-US")} files and folders, more than a restore accepts ` +
        `(${maxEntries.toLocaleString("en-US")} tar entries, ${Math.floor(maxOverheadBytes / (1024 * 1024)).toLocaleString("en-US")} MB of tar headers), so it cannot be made as one archive.`
    );
  }

  return seen;
}

/**
 * Throw BackupArchiveError if any entry name is unportable or repeated, or the
 * archive would pass a limit a restore applies. Lets a caller refuse a doomed
 * backup before it has started a download or opened a file; writeTarGz runs
 * the same check itself.
 *
 * @param {ArchiveEntry[]} entries
 * @param {{ maxEntries?: number, maxOverheadBytes?: number }} [limits]
 */
export function assertArchiveEntries(entries, limits) {
  checkEntries(entries, limits);
}

/**
 * Stream `entries` as a .tar.gz into `output` (any Writable: a file, an HTTP
 * response). `trailer(inventory)`, if given, runs after the last entry and
 * returns in-memory entries to append, so a manifest can list every file with
 * its SHA-256. Resolves with the inventory of every file written once
 * `output` has finished; rejects (and destroys `output`) on any failure. The
 * entry names are checked inside the stream pipeline, so even a failure on
 * the first name leaves `output` closed by `pipeline` rather than half-open.
 *
 * @param {{
 *   entries: ArchiveEntry[],
 *   output: import("node:stream").Writable,
 *   trailer?: ((inventory: InventoryItem[]) => ArchiveEntry[]) | null,
 *   fs?: typeof import("node:fs"),
 * }} options
 * @returns {Promise<{ files: InventoryItem[] }>}
 */
export async function writeTarGz({ entries, output, trailer = null, fs = fsDefault }) {
  /** @type {InventoryItem[]} */
  const inventory = [];
  /** @type {Map<string, { spelling: string, kind: "file" | "directory" }>} */
  let seen = new Map();

  async function* blocks() {
    seen = checkEntries(entries);

    for (const entry of entries) {
      if (entry.kind === "directory") {
        yield* headerBlocks(entry.name, { size: 0, isDirectory: true, mtime: Math.floor(Date.now() / 1000) });
      } else {
        yield* fileBlocks(entry, inventory, fs);
      }
    }

    for (const entry of trailer ? trailer(inventory.slice()) : []) {
      registerName(entry, seen);
      yield* fileBlocks(entry, inventory, fs);
    }

    yield Buffer.alloc(BLOCK * 2, 0);
  }

  await pipeline(Readable.from(blocks(), { objectMode: false }), createGzip(), output);
  return { files: inventory };
}

// ---------------------------------------------------------------- reading

class ByteQueue {
  constructor() {
    /** @type {Buffer[]} */
    this.chunks = [];
    this.length = 0;
  }

  /** @param {Buffer} chunk */
  push(chunk) {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.length += chunk.length;
    }
  }

  /** Remove and return exactly `count` bytes (the caller checked `length`). */
  take(count) {
    const out = Buffer.allocUnsafe(count);
    let filled = 0;

    while (filled < count) {
      const piece = this.takeUpTo(count - filled);
      piece.copy(out, filled);
      filled += piece.length;
    }

    return out;
  }

  /** Remove and return up to `count` bytes from the front, without copying. */
  takeUpTo(count) {
    const first = this.chunks[0];

    if (first.length <= count) {
      this.chunks.shift();
      this.length -= first.length;
      return first;
    }

    this.chunks[0] = first.subarray(count);
    this.length -= count;
    return first.subarray(0, count);
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

function decodeName(bytes) {
  try {
    return UTF8.decode(bytes);
  } catch {
    throw new BackupArchiveError(
      `A file name in the backup is not valid UTF-8 (bytes ${bytes.toString("hex").slice(0, 80)}).`
    );
  }
}

function cString(header, offset, length) {
  const field = header.subarray(offset, offset + length);
  const end = field.indexOf(0);
  return end === -1 ? field : field.subarray(0, end);
}

function parseNumber(header, offset, length, label) {
  const field = header.subarray(offset, offset + length);

  // GNU base-256: the high bit of the first byte marks a binary big-endian number.
  if (field[0] & 0x80) {
    if (field[0] & 0x40) {
      throw new BackupArchiveError(`A backup header has a negative ${label}.`);
    }

    let value = BigInt(field[0] & 0x3f);

    for (let i = 1; i < field.length; i += 1) {
      value = (value << 8n) | BigInt(field[i]);
    }

    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new BackupArchiveError(`A backup header's ${label} is too large.`);
    }

    return Number(value);
  }

  const text = field.toString("latin1").replace(/\0.*$/s, "").trim();

  if (text === "") {
    return 0;
  }

  if (!/^[0-7]+$/.test(text)) {
    throw new BackupArchiveError(`A backup header has an unreadable ${label} (${JSON.stringify(text)}).`);
  }

  return parseInt(text, 8);
}

function verifyChecksum(header, index) {
  const stored = parseNumber(header, 148, 8, "checksum");
  let unsigned = 0;
  let signed = 0;

  for (let i = 0; i < BLOCK; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : header[i];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }

  if (stored !== unsigned && stored !== signed) {
    throw new BackupArchiveError(
      `Entry ${index + 1} of the backup has a header checksum that does not match: the file is damaged.`
    );
  }
}

function parsePaxRecords(buffer) {
  /** @type {Record<string, string>} */
  const records = {};
  let offset = 0;

  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);

    if (space === -1) {
      break;
    }

    const length = Number(buffer.toString("latin1", offset, space));

    if (!Number.isInteger(length) || length <= 0 || offset + length > buffer.length) {
      throw new BackupArchiveError("A pax header in the backup is malformed: the file is damaged.");
    }

    const record = decodeName(buffer.subarray(space + 1, offset + length - 1));
    const equals = record.indexOf("=");

    if (equals > 0) {
      records[record.slice(0, equals)] = record.slice(equals + 1);
    }

    offset += length;
  }

  return records;
}

const ENTRY_TYPE_LABELS = {
  1: "a hard link",
  2: "a symbolic link",
  3: "a character device",
  4: "a block device",
  6: "a FIFO",
  7: "a contiguous file",
  K: "a long link name",
  S: "a sparse file",
  V: "a volume label",
  M: "a multi-volume continuation",
};

/**
 * Extract a .tar.gz into `destDir` (an existing folder, normally a fresh scratch
 * folder), enforcing every rule in the header comment. `allowName(name, kind)`
 * narrows the layout further; `maxTotalBytes` stops the extraction before the
 * files it writes exceed that much space. Resolves with every file's size and
 * SHA-256 and every folder seen. On failure nothing outside `destDir` has been
 * touched; what was written inside it is the caller's to remove. `maxEntries`
 * counts tar headers of any kind and `maxMetadataBytes` every byte read that
 * is not file content (ARCHIVE_MAX_ENTRIES and ARCHIVE_MAX_OVERHEAD_BYTES).
 *
 * @param {{
 *   archivePath: string,
 *   destDir: string,
 *   allowName?: (name: string, kind: "file" | "directory") => boolean,
 *   maxTotalBytes?: number,
 *   maxEntries?: number,
 *   maxMetadataBytes?: number,
 *   platform?: string,
 *   fs?: typeof import("node:fs"),
 * }} options
 * @returns {Promise<{ files: Map<string, { bytes: number, sha256: string }>, directories: Set<string> }>}
 */
export async function extractTarGz({
  archivePath,
  destDir,
  allowName = () => true,
  maxTotalBytes = Infinity,
  // Bounds on work no file-byte budget sees: a flood of headers (each empty
  // file or folder costs a file-system entry) and everything read but never
  // written (header blocks, metadata records, skipped folder data). The
  // writer's bound keeps every backup this app makes inside them.
  maxEntries = ARCHIVE_MAX_ENTRIES,
  maxMetadataBytes = ARCHIVE_MAX_OVERHEAD_BYTES,
  // Which file-name limit applies where the files are written: Windows counts
  // 255 UTF-16 units per part (assertPortableEntryName), Linux and macOS 255
  // UTF-8 bytes.
  platform = process.platform,
  fs = fsDefault,
}) {
  const root = path.resolve(destDir);
  let entryCount = 0;
  let metadataBytes = 0;
  /** @type {Map<string, { bytes: number, sha256: string }>} */
  const files = new Map();
  const directories = new Set();
  const seen = new Map();
  const queue = new ByteQueue();
  let entryIndex = 0;
  let totalBytes = 0;
  let zeroBlocks = 0;
  let ended = false;
  /** @type {{ path?: string, size?: number, longName?: string }} */
  let pending = {};
  /** @type {null | { kind: "file", name: string, remaining: number, size: number, pad: number, handle: import("node:fs/promises").FileHandle, hash: import("node:crypto").Hash }
   *   | { kind: "meta", type: string, remaining: number, pad: number, parts: Buffer[] }
   *   | { kind: "skip", remaining: number }} */
  let current = null;

  const resolveTarget = (name) => {
    const target = path.resolve(root, ...name.split("/"));
    const relative = path.relative(root, target);

    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new BackupArchiveError(`The backup entry ${describe(name)} would be written outside the restore folder.`);
    }

    return target;
  };

  const countOverhead = (bytes) => {
    metadataBytes += bytes;

    if (metadataBytes > maxMetadataBytes) {
      throw new BackupArchiveError(
        "The backup's tar headers and metadata add up to far more than any backup holds: it is damaged or not a backup."
      );
    }
  };

  async function beginEntry(header) {
    verifyChecksum(header, entryIndex);
    entryCount += 1;

    if (entryCount > maxEntries) {
      throw new BackupArchiveError(
        `The backup has more than ${maxEntries.toLocaleString("en-US")} tar entries, far more than this app writes: it is damaged or not a backup.`
      );
    }

    countOverhead(BLOCK);
    const magic = header.toString("latin1", 257, 263);
    const isPosix = magic === "ustar\0";

    if (!isPosix && magic !== "ustar ") {
      throw new BackupArchiveError(
        `Entry ${entryIndex + 1} of the backup is not in a tar format this app reads: the file is damaged or not a backup.`
      );
    }

    const typeCode = header[156];
    const type = typeCode === 0 ? "0" : String.fromCharCode(typeCode);
    const headerSize = parseNumber(header, 124, 12, "size");

    if (type === "x" || type === "g" || type === "L") {
      if (headerSize > MAX_METADATA_BYTES) {
        throw new BackupArchiveError(`A metadata block in the backup is implausibly large (${headerSize} bytes).`);
      }

      countOverhead(headerSize + padding(headerSize).length);

      current = { kind: "meta", type, remaining: headerSize, pad: padding(headerSize).length, parts: [] };
      return;
    }

    let name;

    if (pending.path !== undefined) {
      name = pending.path;
    } else if (pending.longName !== undefined) {
      name = pending.longName;
    } else {
      const base = decodeName(cString(header, 0, 100));
      const prefix = isPosix ? decodeName(cString(header, 345, 155)) : "";
      name = prefix ? `${prefix}/${base}` : base;
    }

    const size = pending.size ?? headerSize;
    pending = {};
    entryIndex += 1;

    while (name.startsWith("./")) {
      name = name.slice(2);
    }

    if (type !== "0" && type !== "5") {
      const label = ENTRY_TYPE_LABELS[type] || `type ${JSON.stringify(type)}`;
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} is ${label} (entry type ${JSON.stringify(type)}); a backup holds only files and folders.`
      );
    }

    if (type === "5") {
      name = name.replace(/\/+$/, "");

      if (name === "" || name === ".") {
        countOverhead(size + padding(size).length);
        current = { kind: "skip", remaining: size + padding(size).length };
        return;
      }
    }

    const kind = type === "5" ? "directory" : "file";
    assertPortableEntryName(name);

    if (platform !== "win32" && name.split("/").some((segment) => Buffer.byteLength(segment, "utf8") > 255)) {
      throw new BackupArchiveError(
        `The backup entry ${describe(name)} has a part longer than 255 bytes, which this system cannot create. Restore this backup on Windows, which allows it.`
      );
    }

    if (!allowName(name, kind)) {
      throw new BackupArchiveError(
        `The backup contains ${describe(name)}, which is not expected in a Corolla Fix Helper backup.`
      );
    }

    registerPath(name, kind, seen);
    const target = resolveTarget(name);

    if (kind === "directory") {
      fs.mkdirSync(target, { recursive: true });
      directories.add(name);
      countOverhead(size + padding(size).length);
      current = { kind: "skip", remaining: size + padding(size).length };
      return;
    }

    totalBytes += size;
    countOverhead(padding(size).length);

    if (totalBytes > maxTotalBytes) {
      throw new BackupArchiveError(
        `There is not enough free disk space to unpack this backup: it needs more than the ${Math.max(1, Math.floor(maxTotalBytes / (1024 * 1024))).toLocaleString("en-US")} MB this drive can spare. Free up space or choose another drive.`
      );
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    let handle;

    try {
      handle = await fs.promises.open(target, "wx");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
        throw new BackupArchiveError(`${describe(name)} already exists in the restore folder; nothing was overwritten.`, {
          cause: error,
        });
      }

      throw error;
    }

    current = { kind: "file", name, remaining: size, size, pad: padding(size).length, handle, hash: createHash("sha256") };
  }

  function finishMeta(meta) {
    const body = Buffer.concat(meta.parts);

    if (meta.type === "x" || meta.type === "g") {
      const records = parsePaxRecords(body);
      // A sparse member's payload is a compact map plus data, not the file's
      // bytes, so writing it out as is would restore a different file. No
      // backup is sparse; refuse every dialect (GNU 0.x/1.0, star) instead of
      // rebuilding one.
      const sparseKey = Object.keys(records).find(
        (key) => /sparse/i.test(key) || key === "SCHILY.realsize"
      );

      if (sparseKey !== undefined) {
        throw new BackupArchiveError(
          `The backup holds a sparse file (pax record ${JSON.stringify(sparseKey)}); a backup holds only ordinary files, so it cannot be restored safely.`
        );
      }

      // A global header changes nothing else about how a backup is read.
      if (meta.type === "g") {
        return;
      }

      if (records.path !== undefined) {
        pending.path = records.path;
      }

      if (records.size !== undefined) {
        if (!/^\d+$/.test(records.size)) {
          throw new BackupArchiveError("A pax size record in the backup is malformed.");
        }

        pending.size = Number(records.size);
      }
    } else if (meta.type === "L") {
      pending.longName = decodeName(cString(body, 0, body.length));
    }
  }

  async function drain() {
    while (true) {
      if (ended) {
        while (queue.length > 0) {
          const piece = queue.takeUpTo(queue.length);
          countOverhead(piece.length);

          if (piece.some((byte) => byte !== 0)) {
            throw new BackupArchiveError("The backup has data after the end of the archive: the file is damaged.");
          }
        }

        return;
      }

      if (current === null) {
        if (queue.length < BLOCK) {
          return;
        }

        const header = queue.take(BLOCK);

        if (header.every((byte) => byte === 0)) {
          countOverhead(BLOCK);
          zeroBlocks += 1;

          if (zeroBlocks === 2) {
            ended = true;
          }

          continue;
        }

        if (zeroBlocks > 0) {
          throw new BackupArchiveError("The backup has an entry after an end-of-archive block: the file is damaged.");
        }

        await beginEntry(header);
        continue;
      }

      if (current.kind === "skip") {
        if (current.remaining === 0) {
          current = null;
          continue;
        }

        if (queue.length === 0) {
          return;
        }

        current.remaining -= queue.takeUpTo(current.remaining).length;
        continue;
      }

      if (current.remaining > 0) {
        if (queue.length === 0) {
          return;
        }

        const piece = queue.takeUpTo(current.remaining);
        current.remaining -= piece.length;

        if (current.kind === "meta") {
          current.parts.push(Buffer.from(piece));
        } else {
          current.hash.update(piece);
          let written = 0;

          while (written < piece.length) {
            const { bytesWritten } = await current.handle.write(piece, written, piece.length - written);
            written += bytesWritten;
          }
        }

        continue;
      }

      if (queue.length < current.pad) {
        return;
      }

      queue.take(current.pad);

      if (current.kind === "meta") {
        finishMeta(current);
      } else {
        await current.handle.close();
        files.set(current.name, { bytes: current.size, sha256: current.hash.digest("hex") });
      }

      current = null;
    }
  }

  // The reason this reader refused the archive. pipeline() can report the
  // teardown of the other streams instead (an AbortError, depending on the
  // Node version and timing), which would hide it.
  /** @type {BackupArchiveError | null} */
  let refusal = null;

  try {
    await pipeline(fs.createReadStream(archivePath), createGunzip(), async (source) => {
      try {
        for await (const chunk of source) {
          queue.push(chunk);
          await drain();
        }
      } catch (error) {
        if (error instanceof BackupArchiveError) {
          refusal = error;
        }

        throw error;
      }
    });
  } catch (error) {
    if (current && current.kind === "file") {
      await current.handle.close().catch(() => {});
    }

    if (refusal) {
      throw refusal;
    }

    if (error instanceof BackupArchiveError) {
      throw error;
    }

    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";

    if (code.startsWith("Z_") || /unexpected end of file|incorrect header check/i.test(String(error))) {
      throw new BackupArchiveError(
        `The backup file is not a complete gzip archive: it is damaged or incomplete (${error instanceof Error ? error.message : String(error)}).`,
        { cause: error }
      );
    }

    throw error;
  }

  if (current !== null) {
    if (current.kind === "file") {
      await current.handle.close().catch(() => {});
      throw new BackupArchiveError(`The backup ends before ${describe(current.name)} is complete: the file is truncated.`);
    }

    throw new BackupArchiveError("The backup ends in the middle of an entry: the file is truncated.");
  }

  if (!ended && !(zeroBlocks === 1 && queue.length === 0)) {
    throw new BackupArchiveError(
      "The backup has no end-of-archive marker: the file is truncated or was not finished."
    );
  }

  return { files, directories };
}
