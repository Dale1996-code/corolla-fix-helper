// CLI: end-to-end backup + restore drill with fake data.
//
//   npm run backup:drill
//
// An export you cannot restore is not a real backup. This drill proves the
// round trip on a throwaway install so it never touches your real data:
//
//   1. Build a temp install (temp DATABASE_FILE + UPLOADS_DIR).
//   2. Seed fake documents, symptoms, procedures, notes, and fake PDFs,
//      including names Windows' own tar.exe crashes on ("❗️", other
//      non-Latin characters) and a long one.
//   3. Export a .tar.gz backup.
//   4. Wipe the database and uploads (simulate data loss).
//   5. Restore from the backup.
//   6. Assert the rows and the PDF bytes came back intact, and that every
//      file was checked against the manifest's SHA-256 list.
//
// Exits non-zero if any assertion fails.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  createBackupArchive,
  restoreBackup,
} from "../services/backupService.js";

const FAKE_PDF_BYTES = Buffer.from(
  "%PDF-1.4\n% Fake Corolla drill PDF\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
  "utf8"
);

// First bytes of a PNG file header; enough to prove the image folder round-trips.
const FAKE_IMAGE_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x44, 0x52, 0x49, 0x4c, 0x4c,
]);

// Stored names shaped like real uploads that broke the old tar-based backup:
// U+2757 U+FE0F, an em dash, Cyrillic and CJK, and a name over 200 characters.
const UNICODE_STORED_FILENAMES = [
  "\u2757\ufe0fTSB-Engine-Control-1776249517837-ab12cd.pdf",
  "Fuel-System-\u2014-Wiring-1776249517900-ij56kl.pdf",
  "\u0421\u0445\u0435\u043c\u0430-\u6f22\u5b57-1776249517901-mn78op.pdf",
  `${"Long-ALLDATA-Title-".repeat(11)}1776249517902-qr90st.pdf`,
];

// Where attachmentService stores image uploads, relative to the uploads dir.
const ATTACHMENT_IMAGE_RELPATH = path.join(
  "attachments",
  "images",
  "drill-symptom-photo.png"
);

const DATABASE_STARTUP_SCRIPT = fileURLToPath(new URL("./databaseStartupCheck.js", import.meta.url));

function seedFakeData({ databaseFile, uploadsDir }) {
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const storedFilename = "drill-brake-guide.pdf";
  fs.writeFileSync(path.join(uploadsDir, storedFilename), FAKE_PDF_BYTES);

  for (const name of UNICODE_STORED_FILENAMES) {
    fs.writeFileSync(path.join(uploadsDir, name), FAKE_PDF_BYTES);
  }

  const attachmentImagePath = path.join(uploadsDir, ATTACHMENT_IMAGE_RELPATH);
  fs.mkdirSync(path.dirname(attachmentImagePath), { recursive: true });
  fs.writeFileSync(attachmentImagePath, FAKE_IMAGE_BYTES);

  // Build the database the way the app does (its own startup steps: every
  // migration plus the settings and vehicle rows), because a restore now
  // refuses a database this version of the app could not start on.
  const created = spawnSync(process.execPath, [DATABASE_STARTUP_SCRIPT], {
    env: { ...process.env, DATABASE_FILE: databaseFile, UPLOADS_DIR: uploadsDir, SEED_DEMO: "0" },
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(created.status, 0, `creating the drill database failed: ${created.stderr}`);

  // Open in WAL mode like the running server, and disable auto-checkpoint so a
  // freshly committed row stays in the `-wal` sidecar. This exercises the
  // live-server case: the connection is still open at export time.
  const db = new DatabaseSync(databaseFile);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA wal_autocheckpoint = 0;");
  const vehicleId = db.prepare("SELECT id FROM vehicles ORDER BY id LIMIT 1").get().id;
  const addDocument = db.prepare(
    `INSERT INTO documents (vehicle_id, title, original_filename, stored_filename, system, document_type)
     VALUES (?, ?, ?, ?, 'brakes', 'manual')`
  );

  addDocument.run(vehicleId, "Brake Service Guide", storedFilename, storedFilename);

  for (const name of UNICODE_STORED_FILENAMES) {
    addDocument.run(vehicleId, name, name, name);
  }
  db.prepare("INSERT INTO symptoms (vehicle_id, title) VALUES (?, ?)").run(vehicleId, "Squealing brakes");
  db.prepare("INSERT INTO procedures (vehicle_id, title) VALUES (?, ?)").run(
    vehicleId,
    "Replace front brake pads"
  );
  db.prepare("INSERT INTO notes (vehicle_id, content) VALUES (?, ?)").run(
    vehicleId,
    "Torque caliper bolts to spec."
  );

  const counts = readCounts(db);

  // Hand back the still-open connection so the export runs against a live WAL,
  // matching how the server exports backups while running.
  return { storedFilename, counts, db };
}

function readCounts(db) {
  const count = (table) =>
    db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

  return {
    vehicles: count("vehicles"),
    documents: count("documents"),
    symptoms: count("symptoms"),
    procedures: count("procedures"),
    notes: count("notes"),
  };
}

async function runDrill() {
  const drillRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "corolla-fix-helper-drill-")
  );
  const databaseFile = path.join(drillRoot, "data", "corolla-fix-helper.db");
  const uploadsDir = path.join(drillRoot, "uploads");
  const archivePath = path.join(drillRoot, "drill-backup.tar.gz");

  try {
    console.log("1. Seeding fake data ...");
    const {
      storedFilename,
      counts: seededCounts,
      db: liveDb,
    } = seedFakeData({
      databaseFile,
      uploadsDir,
    });
    console.log(
      `   seeded ${JSON.stringify(seededCounts)} + ${1 + UNICODE_STORED_FILENAMES.length} PDFs (${UNICODE_STORED_FILENAMES.length} with non-ASCII or long names)`
    );

    console.log("2. Exporting backup (live WAL connection still open) ...");
    await createBackupArchive({
      databaseFile,
      uploadsDir,
      outFile: archivePath,
      db: liveDb,
    });
    liveDb.close();
    assert.ok(fs.existsSync(archivePath), "backup archive should exist");

    console.log("3. Wiping live data ...");
    fs.rmSync(databaseFile, { force: true });
    fs.rmSync(uploadsDir, { recursive: true, force: true });
    assert.ok(!fs.existsSync(databaseFile), "database should be gone");
    assert.ok(!fs.existsSync(uploadsDir), "uploads should be gone");

    console.log("4. Restoring from backup ...");
    const restored = await restoreBackup({
      archivePath,
      databaseFile,
      uploadsDir,
      keepSnapshot: false,
    });
    assert.equal(restored.inventory.state, "verified", "every file should match the manifest");
    assert.deepEqual(restored.documentsWithoutFile, [], "every document should have its PDF");

    console.log("5. Verifying round-trip integrity ...");
    const restoredDb = new DatabaseSync(databaseFile);
    const restoredCounts = readCounts(restoredDb);
    restoredDb.close();
    assert.deepEqual(
      restoredCounts,
      seededCounts,
      "row counts should match after restore"
    );

    const restoredPdf = fs.readFileSync(path.join(uploadsDir, storedFilename));
    assert.ok(
      restoredPdf.equals(FAKE_PDF_BYTES),
      "restored PDF bytes should match the original"
    );

    const restoredImage = fs.readFileSync(
      path.join(uploadsDir, ATTACHMENT_IMAGE_RELPATH)
    );
    assert.ok(
      restoredImage.equals(FAKE_IMAGE_BYTES),
      "restored attachment image bytes should match the original"
    );

    for (const name of UNICODE_STORED_FILENAMES) {
      assert.ok(
        fs.readFileSync(path.join(uploadsDir, name)).equals(FAKE_PDF_BYTES),
        `restored ${name} should match the original`
      );
    }

    console.log("");
    console.log(
      "Backup + restore drill PASSED. Data, PDFs (including non-ASCII names), and attachment image came back intact."
    );
  } finally {
    fs.rmSync(drillRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runDrill();
  } catch (error) {
    console.error("");
    console.error(`Backup + restore drill FAILED: ${error.message || error}`);
    process.exitCode = 1;
  }
}
