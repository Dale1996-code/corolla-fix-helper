import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { gzipSync } from "node:zlib";

import {
  BackupArchiveError,
  archiveOverheadBound,
  assertArchiveEntries,
  assertPortableEntryName,
  extractTarGz,
  writeTarGz,
} from "../src/services/backupArchive.js";

// The backup archive is a standard .tar.gz written and read in-process. It
// replaced the system tar binary, whose Windows build (bsdtar 3.8.9) crashes
// creating an entry whose name holds a character outside the ANSI code page
// (the four real "❗️" PDF names) and skips such an entry when extracting.

let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-archive-test-"));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

// Names the real library holds or that the old tar could not survive.
const HARD_NAMES = [
  "uploads/\u2757\ufe0fTSB-Engine-Control-1776249517837-ab12cd.pdf", // warning sign + VS16
  "uploads/Fuel-System-\u2014-Wiring-1776249517837-ef34gh.pdf", // em dash (document #730)
  "uploads/ohm\u03a9.pdf",
  "uploads/zh\u0416.pdf",
  "uploads/han\u6f22.pdf",
  "uploads/car\u{1f697}.pdf", // astral: a surrogate pair in UTF-16
  "uploads/caf\u00e9.pdf",
  `uploads/${"Long-ALLDATA-Title-".repeat(11)}1776249517837-xy.pdf`, // > 200 characters
  "uploads/!SFI-Chart-[12_2007-]-(ALL-(-DTC-));semi,comma.pdf",
  "uploads/attachments/images/caliper-photo.png",
];

function writeSourceTree(files) {
  const sourceDir = path.join(tempRoot, "source");

  for (const [name, bytes] of Object.entries(files)) {
    const filePath = path.join(sourceDir, ...name.split("/"));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, bytes);
  }

  return sourceDir;
}

function entriesFor(sourceDir, files) {
  const directories = new Set();

  for (const name of Object.keys(files)) {
    const parts = name.split("/");

    for (let i = 1; i < parts.length; i += 1) {
      directories.add(parts.slice(0, i).join("/"));
    }
  }

  return [
    ...[...directories].sort().map((name) => ({ name, kind: "directory" })),
    ...Object.keys(files).map((name) => ({
      name,
      kind: "file",
      sourcePath: path.join(sourceDir, ...name.split("/")),
    })),
  ];
}

async function writeArchive(entries, options = {}) {
  const archivePath = path.join(tempRoot, `archive-${randomBytes(4).toString("hex")}.tar.gz`);
  const result = await writeTarGz({
    entries,
    output: fs.createWriteStream(archivePath, { flags: "wx" }),
    ...options,
  });
  return { archivePath, result };
}

function freshDir(name) {
  const dir = path.join(tempRoot, name);
  fs.mkdirSync(dir);
  return dir;
}

function listTree(rootDir) {
  const found = [];

  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), name);
      } else {
        found.push(name);
      }
    }
  };

  walk(rootDir, "");
  return found.sort();
}

// ---- An independent, deliberately minimal tar builder for hostile archives.

function octal(value, width) {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function rawHeader({ name, size = 0, type = "0", linkname = "", nameBytes = null, badChecksum = false }) {
  const header = Buffer.alloc(512, 0);
  (nameBytes || Buffer.from(name, "utf8")).copy(header, 0, 0, 100);
  header.write(octal(0o644, 8), 100, "ascii");
  header.write(octal(0, 8), 108, "ascii");
  header.write(octal(0, 8), 116, "ascii");
  header.write(octal(size, 12), 124, "ascii");
  header.write(octal(1_700_000_000, 12), 136, "ascii");
  header.write(type, 156, "ascii");
  header.write(linkname, 157, "utf8");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  header.fill(0x20, 148, 156);
  let sum = 0;

  for (const byte of header) {
    sum += byte;
  }

  header.write(`${(badChecksum ? sum + 1 : sum).toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

function rawEntry(spec, data = Buffer.alloc(0)) {
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512, 0);
  return Buffer.concat([rawHeader({ ...spec, size: spec.size ?? data.length }), data, padding]);
}

function rawArchive(parts, { end = true } = {}) {
  return gzipSync(Buffer.concat([...parts, end ? Buffer.alloc(1024, 0) : Buffer.alloc(0)]));
}

function writeRaw(buffer) {
  const archivePath = path.join(tempRoot, `raw-${randomBytes(4).toString("hex")}.tar.gz`);
  fs.writeFileSync(archivePath, buffer);
  return archivePath;
}

async function assertRejected(archivePath, pattern, options = {}) {
  const destDir = freshDir(`dest-${randomBytes(4).toString("hex")}`);
  await assert.rejects(
    extractTarGz({ archivePath, destDir, ...options }),
    (error) => {
      assert.ok(error instanceof BackupArchiveError, `expected BackupArchiveError, got ${error?.name}: ${error?.message}`);
      assert.match(error.message, pattern);
      return true;
    }
  );
  return destDir;
}

// ---- Round trips

test("every name and every byte survives a round trip, including the names that crashed Windows tar", async () => {
  const files = Object.fromEntries(HARD_NAMES.map((name, index) => [name, Buffer.from(`%PDF-1.4 file ${index}\n`)]));
  files["uploads/empty.pdf"] = Buffer.alloc(0);
  files["uploads/large.pdf"] = randomBytes(1_500_123); // crosses many read and gzip chunk boundaries
  const sourceDir = writeSourceTree(files);

  const { archivePath, result } = await writeArchive(entriesFor(sourceDir, files));
  const destDir = freshDir("restored");
  const extracted = await extractTarGz({ archivePath, destDir });

  assert.deepEqual(listTree(destDir), Object.keys(files).sort());

  for (const [name, bytes] of Object.entries(files)) {
    const restored = fs.readFileSync(path.join(destDir, ...name.split("/")));
    assert.ok(restored.equals(bytes), `bytes differ for ${name}`);
    assert.deepEqual(extracted.files.get(name), { bytes: bytes.length, sha256: sha256(bytes) });
  }

  assert.deepEqual(
    new Map(result.files.map((file) => [file.name, { bytes: file.bytes, sha256: file.sha256 }])),
    extracted.files,
    "the writer's inventory and the reader's must agree"
  );
});

test("an in-memory entry and a trailer written after the inventory are part of the archive", async () => {
  const files = { "uploads/a.pdf": Buffer.from("%PDF-1.4 a") };
  const sourceDir = writeSourceTree(files);
  let inventorySeen = null;

  const { archivePath } = await writeArchive(
    [...entriesFor(sourceDir, files), { name: "note.txt", kind: "file", data: Buffer.from("hello") }],
    {
      trailer: (inventory) => {
        inventorySeen = inventory.map((file) => file.name);
        return [{ name: "manifest.json", kind: "file", data: Buffer.from(JSON.stringify(inventory)) }];
      },
    }
  );

  assert.deepEqual(inventorySeen, ["uploads/a.pdf", "note.txt"]);
  const destDir = freshDir("restored");
  await extractTarGz({ archivePath, destDir });
  const manifest = JSON.parse(fs.readFileSync(path.join(destDir, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.map((file) => file.name), ["uploads/a.pdf", "note.txt"]);
  assert.equal(fs.readFileSync(path.join(destDir, "note.txt"), "utf8"), "hello");
});

test("the writer refuses a name that a restore would refuse, so it never makes an unrestorable backup", async () => {
  for (const name of ["uploads/CON.pdf", "uploads/trailing-dot.", "uploads/a:b.pdf", "../escape.pdf", "uploads\\win.pdf"]) {
    await assert.rejects(
      writeArchive([{ name, kind: "file", data: Buffer.from("x") }]),
      (error) => error instanceof BackupArchiveError,
      `writer accepted ${JSON.stringify(name)}`
    );
  }
});

// An fs whose open() for files ending in `suffix` runs `onOpen` and can wrap
// the handle, so a test can change a real file at an exact point.
function fsWithOpenHook(suffix, onOpen) {
  return {
    ...fs,
    promises: {
      ...fs.promises,
      open: async (target, flags) => {
        const handle = await fs.promises.open(target, flags);
        return String(target).endsWith(suffix) ? onOpen(String(target), handle) : handle;
      },
    },
  };
}

test("a source file that disappears after the backup started fails the archive instead of leaving a hole", async () => {
  const first = path.join(tempRoot, "first.pdf");
  const gone = path.join(tempRoot, "gone.pdf");
  fs.writeFileSync(first, "%PDF-1.4 first");
  fs.writeFileSync(gone, "%PDF-1.4 listed, then removed");
  // Both files exist when the backup is listed; the second is deleted once
  // the writer has opened the first.
  const removeSecond = fsWithOpenHook("first.pdf", (_target, handle) => {
    fs.rmSync(gone);
    return handle;
  });

  await assert.rejects(
    writeArchive(
      [
        { name: "uploads/first.pdf", kind: "file", sourcePath: first },
        { name: "uploads/gone.pdf", kind: "file", sourcePath: gone },
      ],
      { fs: removeSecond }
    ),
    /Could not read uploads\/gone\.pdf/
  );
  assert.equal(fs.existsSync(gone), false, "the file really went away mid-backup");
});

for (const [label, change, pattern] of [
  ["shrinks", (target, size) => fs.truncateSync(target, Math.floor(size / 2)), /got shorter while it was being backed up/],
  ["grows", (target) => fs.appendFileSync(target, "appended while the backup read it"), /got longer while it was being backed up/],
]) {
  test(`a source file that ${label} after its size was measured fails the archive`, async () => {
    const source = path.join(tempRoot, "changing.pdf");
    fs.writeFileSync(source, randomBytes(256 * 1024));
    // The writer measures the open file, then reads exactly that many bytes:
    // change the file right after the measurement.
    const changeAfterStat = fsWithOpenHook("changing.pdf", (target, handle) => ({
      stat: async () => {
        const stat = await handle.stat();
        change(target, stat.size);
        return stat;
      },
      read: (...args) => handle.read(...args),
      close: () => handle.close(),
    }));

    await assert.rejects(
      writeArchive([{ name: "uploads/changing.pdf", kind: "file", sourcePath: source }], { fs: changeAfterStat }),
      pattern
    );
  });
}

// ---- Compatibility with standard tar tools

function findInteropTar() {
  const candidates =
    process.platform === "win32"
      ? ["C:\\Program Files\\Git\\usr\\bin\\tar.exe"]
      : ["tar"];

  for (const tar of candidates) {
    if (spawnSync(tar, ["--version"], { stdio: "ignore" }).status === 0) {
      return tar;
    }
  }

  return null;
}

const interopTar = findInteropTar();

test(
  "a standard tar tool reads our archive with the same names and bytes",
  { skip: interopTar ? false : "no GNU tar to compare with" },
  () => {
    const files = Object.fromEntries(HARD_NAMES.map((name, index) => [name, Buffer.from(`bytes ${index}`)]));
    const sourceDir = writeSourceTree(files);

    return writeArchive(entriesFor(sourceDir, files)).then(({ archivePath }) => {
      const destDir = freshDir("by-tar");
      const run = spawnSync(interopTar, ["-xzf", path.basename(archivePath), "-C", path.basename(destDir)], {
        cwd: tempRoot,
        encoding: "utf8",
      });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(listTree(destDir), Object.keys(files).sort());

      for (const [name, bytes] of Object.entries(files)) {
        assert.ok(fs.readFileSync(path.join(destDir, ...name.split("/"))).equals(bytes), name);
      }
    });
  }
);

function findLegacyTar() {
  if (process.platform === "win32") {
    const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    return fs.existsSync(tar) ? tar : null;
  }

  return spawnSync("tar", ["--version"], { stdio: "ignore" }).status === 0 ? "tar" : null;
}

const legacyTar = findLegacyTar();

test(
  "an archive written by the system tar, as every older backup was, still extracts",
  { skip: legacyTar ? false : "no system tar" },
  async () => {
    // Only names the old tar could write: it crashed on the others.
    const files = {
      "database/app.db": Buffer.from("SQLite format 3\0 pretend"),
      "uploads/plain.pdf": Buffer.from("%PDF-1.4 plain"),
      "uploads/Fuel-\u2014-dash.pdf": Buffer.from("%PDF-1.4 dash"),
      [`uploads/${"long-name-".repeat(16)}end.pdf`]: Buffer.from("%PDF-1.4 long"), // GNU 'L' or pax path
      "uploads/attachments/images/photo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      "manifest.json": Buffer.from("{}"),
    };
    const sourceDir = writeSourceTree(files);
    const archivePath = path.join(tempRoot, "legacy.tar.gz");
    const run = spawnSync(legacyTar, ["-czf", archivePath, "-C", sourceDir, "database", "uploads", "manifest.json"], {
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);

    const destDir = freshDir("restored");
    const extracted = await extractTarGz({ archivePath, destDir });
    assert.deepEqual([...extracted.files.keys()].sort(), Object.keys(files).sort());

    for (const [name, bytes] of Object.entries(files)) {
      assert.ok(fs.readFileSync(path.join(destDir, ...name.split("/"))).equals(bytes), name);
    }
  }
);

// ---- Hostile and damaged archives

const UNSAFE_NAMES = [
  ["../escape.pdf", /unsafe|outside/i],
  ["uploads/../../escape.pdf", /unsafe|outside/i],
  ["/etc/passwd", /absolute/i],
  ["C:/Windows/evil.dll", /absolute/i],
  ["uploads\\win.pdf", /backslash/i],
  ["uploads/doc.pdf:hidden-stream", /not allowed/i],
  ["uploads/CON.pdf", /reserved/i],
  ["uploads/aux", /reserved/i],
  ["uploads/trailing-dot.", /end with/i],
  ["uploads/trailing-space ", /end with/i],
  ["uploads//double.pdf", /empty/i],
  ["uploads/./dot.pdf", /unsafe/i],
  ["uploads/bell\u0007.pdf", /control/i],
  // Windows 8.3 short names can name a different file or folder on disk.
  ["uploads/ATTACH~1/photo.png", /short name/i],
  ["uploads/LONGFI~1.PDF", /short name/i],
  // A tilde inside the alias stem: Windows makes "ABC~DE~1" for "abc~de-more".
  ["uploads/ABC~DE~1/photo.png", /short name/i],
];

// Names a restore must accept: an 8.3 stem is at most eight characters, and
// DEL (U+007F) is legal in a Windows file name and kept by the upload
// sanitizer, so refusing either would block every backup that held one.
// A space (or + , ; = [ ]) cannot appear in an 8.3 alias, so "A B~1.pdf" is a long name.
for (const name of ["uploads/REPORT~123456.PDF", "uploads/photo~1.jpeg", "uploads/report\u007f.pdf", "uploads/A B~1.pdf", "uploads/x+y~2.pdf"]) {
  test(`a backup round-trips the entry name ${JSON.stringify(name)}`, async () => {
    const { archivePath } = await writeArchive([
      { name: "uploads", kind: "directory" },
      { name, kind: "file", data: Buffer.from("payload") },
    ]);
    const destDir = freshDir("accepted-name");
    const { files } = await extractTarGz({ archivePath, destDir });
    assert.ok(files.has(name));
  });
}

for (const [name, pattern] of UNSAFE_NAMES) {
  test(`extraction refuses the entry name ${JSON.stringify(name)} and writes nothing outside the folder`, async () => {
    const archivePath = writeRaw(rawArchive([rawEntry({ name }, Buffer.from("payload"))]));
    const destDir = await assertRejected(archivePath, pattern);
    assert.ok(!fs.existsSync(path.join(tempRoot, "escape.pdf")));
    assert.ok(!fs.existsSync(path.join(path.dirname(tempRoot), "escape.pdf")));
    assert.deepEqual(listTree(destDir), []);
  });
}

test("assertPortableEntryName accepts every name the real library uses", () => {
  for (const name of [...HARD_NAMES, "uploads/.gitkeep", "database/corolla-fix-helper.db", "manifest.json"]) {
    assert.doesNotThrow(() => assertPortableEntryName(name), name);
  }
});

for (const [type, label] of [
  ["2", "symbolic link"],
  ["1", "hard link"],
  ["3", "character device"],
  ["4", "block device"],
  ["6", "FIFO"],
  ["S", "GNU sparse file"],
]) {
  test(`extraction refuses a ${label} entry`, async () => {
    const archivePath = writeRaw(rawArchive([rawEntry({ name: "uploads/link.pdf", type, linkname: "../../outside" })]));
    await assertRejected(archivePath, /type/i);
  });
}

test("extraction refuses an entry outside the allowed layout", async () => {
  const archivePath = writeRaw(rawArchive([rawEntry({ name: "evil.exe" }, Buffer.from("MZ"))]));
  await assertRejected(archivePath, /not expected/i, {
    allowName: (name) => name === "manifest.json" || name.startsWith("uploads/"),
  });
});

test("extraction refuses a name that appears twice, even in another letter case", async () => {
  for (const second of ["uploads/a.pdf", "uploads/A.PDF"]) {
    const archivePath = writeRaw(
      rawArchive([rawEntry({ name: "uploads/a.pdf" }, Buffer.from("one")), rawEntry({ name: second }, Buffer.from("two"))])
    );
    await assertRejected(archivePath, /more than once/i);
  }
});

test("extraction refuses a name that is not valid UTF-8", async () => {
  const nameBytes = Buffer.concat([Buffer.from("uploads/bad-"), Buffer.from([0xff, 0xfe]), Buffer.from(".pdf")]);
  const archivePath = writeRaw(rawArchive([rawEntry({ name: "", nameBytes }, Buffer.from("x"))]));
  await assertRejected(archivePath, /UTF-8/);
});

test("extraction detects a damaged header", async () => {
  const archivePath = writeRaw(
    gzipSync(Buffer.concat([rawHeader({ name: "uploads/a.pdf", size: 1, badChecksum: true }), Buffer.alloc(512), Buffer.alloc(1024)]))
  );
  await assertRejected(archivePath, /checksum/i);
});

test("extraction detects an archive whose file data stops early", async () => {
  const whole = Buffer.concat([rawHeader({ name: "uploads/a.pdf", size: 4096 }), Buffer.alloc(1024, 0x41)]);
  await assertRejected(writeRaw(gzipSync(whole)), /ends before|truncated/i);
});

test("extraction detects an archive with no end-of-archive marker", async () => {
  const archivePath = writeRaw(rawArchive([rawEntry({ name: "uploads/a.pdf" }, Buffer.from("a"))], { end: false }));
  await assertRejected(archivePath, /end-of-archive|truncated/i);
});

test("extraction detects a cut-off gzip stream", async () => {
  const files = { "uploads/a.pdf": randomBytes(200_000) };
  const { archivePath } = await writeArchive(entriesFor(writeSourceTree(files), files));
  const bytes = fs.readFileSync(archivePath);
  await assertRejected(writeRaw(bytes.subarray(0, Math.floor(bytes.length / 2))), /damaged|incomplete|truncated|end/i);
});

test("extraction detects data after the end of the archive", async () => {
  const tarBytes = Buffer.concat([rawEntry({ name: "uploads/a.pdf" }, Buffer.from("a")), Buffer.alloc(1024), Buffer.from("smuggled")]);
  await assertRejected(writeRaw(gzipSync(tarBytes)), /after the end/i);
});

test("extraction refuses a file that is not a gzip archive", async () => {
  const archivePath = path.join(tempRoot, "not-an-archive.tar.gz");
  fs.writeFileSync(archivePath, "%PDF-1.4 this is not a backup");
  await assertRejected(archivePath, /not a .*gzip|damaged/i);
});

test("extraction stops before filling the disk when the archive is larger than the space allowed", async () => {
  const files = { "uploads/a.pdf": randomBytes(10_000), "uploads/b.pdf": randomBytes(10_000) };
  const { archivePath } = await writeArchive(entriesFor(writeSourceTree(files), files));
  await assertRejected(archivePath, /not enough free disk space to unpack this backup: .*\b1 MB\b.*Free up space or choose another drive/, { maxTotalBytes: 15_000 });
});

test("extraction never overwrites a file already in the destination", async () => {
  const files = { "uploads/a.pdf": Buffer.from("from the archive") };
  const { archivePath } = await writeArchive(entriesFor(writeSourceTree(files), files));
  const destDir = freshDir("occupied");
  fs.mkdirSync(path.join(destDir, "uploads"));
  fs.writeFileSync(path.join(destDir, "uploads", "a.pdf"), "already here");

  await assert.rejects(extractTarGz({ archivePath, destDir }), /exists/i);
  assert.equal(fs.readFileSync(path.join(destDir, "uploads", "a.pdf"), "utf8"), "already here");
});

// A sparse member's payload is a compact map plus data, not the file's bytes:
// writing it out as is would restore a different file. No backup this app
// makes is sparse, so any sparse description is refused rather than rebuilt.
function paxBody(records) {
  return Buffer.concat(
    Object.entries(records).map(([key, value]) => {
      const text = ` ${key}=${value}\n`;
      let length = Buffer.byteLength(text) + 1;
      length = Buffer.byteLength(text) + String(length).length;
      return Buffer.from(`${length}${text}`, "utf8");
    })
  );
}

const SPARSE_VARIANTS = [
  [
    "GNU sparse 1.0",
    "x",
    { "GNU.sparse.major": "1", "GNU.sparse.minor": "0", "GNU.sparse.name": "uploads/sparse.pdf", "GNU.sparse.realsize": "4096" },
    "uploads/GNUSparseFile.0/sparse.pdf",
  ],
  ["GNU sparse 0.1", "x", { "GNU.sparse.size": "4096", "GNU.sparse.numblocks": "1", "GNU.sparse.map": "0,7" }, "uploads/sparse.pdf"],
  ["star sparse size", "x", { "SCHILY.realsize": "4096" }, "uploads/sparse.pdf"],
  ["GNU sparse in a global header", "g", { "GNU.sparse.size": "4096", "GNU.sparse.map": "0,7" }, "uploads/sparse.pdf"],
];

for (const [label, type, records, memberName] of SPARSE_VARIANTS) {
  test(`extraction refuses a sparse file (${label}) instead of writing its compact payload as the file`, async () => {
    const archivePath = writeRaw(
      rawArchive([
        rawEntry({ name: "PaxHeaders/sparse", type }, paxBody(records)),
        rawEntry({ name: memberName }, Buffer.from("%PDF-1")),
      ])
    );
    const destDir = await assertRejected(archivePath, /sparse/i);
    assert.deepEqual(listTree(destDir), []);
  });
}

test("extraction refuses two spellings of one folder, which Windows would merge into one", async () => {
  for (const [first, second] of [
    ["uploads/Photos/a.pdf", "uploads/photos/b.pdf"],
    // The same accented name, composed and decomposed.
    ["uploads/R\u00e9sum\u00e9/a.pdf", "uploads/Re\u0301sume\u0301/b.pdf"],
    // NTFS compares names upper-cased: both Greek sigmas are "\u03a3".
    ["uploads/\u03c3/a.pdf", "uploads/\u03c2/b.pdf"],
  ]) {
    const archivePath = writeRaw(
      rawArchive([rawEntry({ name: first }, Buffer.from("a")), rawEntry({ name: second }, Buffer.from("b"))])
    );
    await assertRejected(archivePath, /letter case or Unicode form/);
  }
});

test("extraction refuses a name that is both a file and a folder", async () => {
  const archivePath = writeRaw(
    rawArchive([rawEntry({ name: "uploads/report" }, Buffer.from("a")), rawEntry({ name: "uploads/report/b.pdf" }, Buffer.from("b"))])
  );
  await assertRejected(archivePath, /both a file and a folder/);
});

test("the writer refuses two spellings of one folder, so it never makes an archive a restore would refuse", async () => {
  await assert.rejects(
    writeArchive([
      { name: "uploads/Photos/a.pdf", kind: "file", data: Buffer.from("a") },
      { name: "uploads/photos/b.pdf", kind: "file", data: Buffer.from("b") },
    ]),
    /letter case or Unicode form/
  );
});

test("extraction stops at an entry count far beyond any real backup, however small the files", async () => {
  const parts = ["a", "b", "c", "d"].map((letter) => rawEntry({ name: `uploads/${letter}.pdf` }));
  const archivePath = writeRaw(rawArchive(parts));
  await assertRejected(archivePath, /more than 3 tar entries/, { maxEntries: 3 });
});

test("extraction stops when metadata records add up past the limit, even though they are never written to disk", async () => {
  const comment = paxBody({ comment: "x".repeat(600) });
  const archivePath = writeRaw(
    rawArchive([
      rawEntry({ name: "PaxHeaders/g1", type: "g" }, comment),
      rawEntry({ name: "PaxHeaders/g2", type: "g" }, comment),
      rawEntry({ name: "uploads/a.pdf" }, Buffer.from("a")),
    ])
  );
  await assertRejected(archivePath, /metadata/i, { maxMetadataBytes: 1000 });
});

test("extraction counts every tar header toward the entry limit, repeated root folders included", async () => {
  const roots = Array.from({ length: 5 }, () => rawEntry({ name: "./", type: "5" }));
  const archivePath = writeRaw(rawArchive([...roots, rawEntry({ name: "uploads/a.pdf" }, Buffer.from("a"))]));
  await assertRejected(archivePath, /more than 3 tar entries/, { maxEntries: 3 });
});

test("extraction counts empty metadata headers and skipped folder data toward the metadata limit", async () => {
  const empties = Array.from({ length: 6 }, (_, index) => rawEntry({ name: `PaxHeaders/g${index}`, type: "g" }));
  await assertRejected(
    writeRaw(rawArchive([...empties, rawEntry({ name: "uploads/a.pdf" }, Buffer.from("a"))])),
    /metadata/i,
    { maxMetadataBytes: 2048 }
  );

  const folderWithData = rawEntry({ name: "uploads/folder", type: "5" }, Buffer.alloc(4096, 1));
  await assertRejected(writeRaw(rawArchive([folderWithData])), /metadata/i, { maxMetadataBytes: 2048 });
});

test("the writer's bound covers everything extraction counts, so it never makes an archive a restore refuses", async () => {
  const entries = [
    { name: "uploads", kind: "directory" },
    { name: "uploads/short.pdf", kind: "file", data: Buffer.from("a") },
    { name: `uploads/${"long-name-".repeat(20)}.pdf`, kind: "file", data: Buffer.from("b") },
    { name: "uploads/\u2757\ufe0fTSB-wiring.pdf", kind: "file", data: Buffer.from("c") },
    { name: "uploads/\u0416", kind: "directory" },
    { name: "uploads/\u0416/\u6f22.pdf", kind: "file", data: Buffer.from("d") },
  ];
  const bound = archiveOverheadBound(entries);
  const { archivePath } = await writeArchive(entries);

  // Extraction under exactly the writer's bound succeeds ...
  await extractTarGz({ archivePath, destDir: freshDir("bound"), maxEntries: bound.entries, maxMetadataBytes: bound.bytes });

  // ... and the writer refuses up front whenever its bound exceeds the limits.
  assert.throws(() => assertArchiveEntries(entries, { maxEntries: bound.entries - 1 }), /more than a restore accepts/);
  assert.throws(() => assertArchiveEntries(entries, { maxOverheadBytes: bound.bytes - 1 }), /more than a restore accepts/);
});

test("a path part longer than Windows allows (255 characters) is refused by extraction and by the writer", async () => {
  // Plain headers hold only 100 bytes of name, so a long name travels in a pax record.
  const longName = `uploads/${"a".repeat(252)}.pdf`;
  const archivePath = writeRaw(
    rawArchive([
      rawEntry({ name: "PaxHeaders/long", type: "x" }, paxBody({ path: longName })),
      rawEntry({ name: "uploads/placeholder.pdf" }, Buffer.from("x")),
    ])
  );
  const destDir = await assertRejected(archivePath, /longer than 255/);
  assert.deepEqual(listTree(destDir), []);
  assert.throws(() => assertPortableEntryName(longName), /longer than 255/);
});

test("extraction counts zero padding after the end of the archive toward the overhead limit", async () => {
  // A gzip run of zeros compresses about a thousandfold, so without a count
  // a small file could make the reader scan gigabytes it never writes.
  const tarBytes = Buffer.concat([rawEntry({ name: "uploads/a.pdf" }, Buffer.from("a")), Buffer.alloc(1024 + 64 * 1024, 0)]);
  const archivePath = writeRaw(gzipSync(tarBytes));
  await assertRejected(archivePath, /add up/, { maxMetadataBytes: 8192 });
});

test("extraction counts each file's block padding toward the overhead limit", async () => {
  const parts = ["a", "b", "c", "d", "e", "f"].map((letter) => rawEntry({ name: `uploads/${letter}.pdf` }, Buffer.from(letter)));
  // Six headers (3,072 bytes) and the end marker (1,024) fit; with six
  // paddings of 511 bytes they do not.
  await assertRejected(writeRaw(rawArchive(parts)), /add up/, { maxMetadataBytes: 5000 });
});

test("unpacking on Linux or macOS refuses a name longer than their 255-byte limit, with a clear reason", async () => {
  // 100 Han characters are 100 UTF-16 units (fine on Windows) but 300 UTF-8 bytes.
  const name = `uploads/${"\u6f22".repeat(100)}.pdf`;
  const archivePath = writeRaw(
    rawArchive([
      rawEntry({ name: "PaxHeaders/long", type: "x" }, paxBody({ path: name })),
      rawEntry({ name: "uploads/placeholder.pdf" }, Buffer.from("x")),
    ])
  );

  for (const platform of ["linux", "darwin"]) {
    await assertRejected(archivePath, /255 bytes/, { platform });
  }
});

test(
  "unpacking on Windows accepts a name part of 255 characters or fewer, however many UTF-8 bytes it takes",
  // Only a Windows file system can hold the file: ext4 and APFS refuse it.
  { skip: process.platform !== "win32" && "needs a file system that counts UTF-16 units (Windows)" },
  async () => {
    const name = `uploads/${"\u6f22".repeat(100)}.pdf`;
    const archivePath = writeRaw(
      rawArchive([
        rawEntry({ name: "PaxHeaders/long", type: "x" }, paxBody({ path: name })),
        rawEntry({ name: "uploads/placeholder.pdf" }, Buffer.from("x")),
      ])
    );
    const { files } = await extractTarGz({ archivePath, destDir: freshDir("windows"), platform: "win32" });
    assert.ok(files.has(name));
  }
);

test("a source file rewritten in place to the same length while it is read fails the archive", async () => {
  const source = path.join(tempRoot, "rewritten.pdf");
  const size = 3 * 1024 * 1024;
  fs.writeFileSync(source, randomBytes(size));
  // An old time, so the rewrite's modification time is certainly different.
  fs.utimesSync(source, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  let reads = 0;
  // After the first chunk, another program saves a new version of the same
  // length over it: without a check the archive would hold the old first
  // chunk and the new rest, with a SHA-256 of that mix.
  const rewriteMidRead = fsWithOpenHook("rewritten.pdf", (target, handle) => ({
    stat: (...args) => handle.stat(...args),
    read: async (...args) => {
      const result = await handle.read(...args);
      reads += 1;

      if (reads === 1) {
        fs.writeFileSync(target, randomBytes(size));
      }

      return result;
    },
    close: () => handle.close(),
  }));

  await assert.rejects(
    writeArchive([{ name: "uploads/rewritten.pdf", kind: "file", sourcePath: source }], { fs: rewriteMidRead }),
    /changed while it was being backed up/
  );
  assert.ok(reads > 1, "the rewrite happened mid-read");
});
