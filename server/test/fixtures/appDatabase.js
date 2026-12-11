import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A database the app itself made: backup verification and restore now run the
// app's real startup steps on a copy of the backup's database, so a fixture
// with three bare tables is no longer a backup the app would accept. The
// template is built once per test process by running those same startup steps
// (src/scripts/databaseStartupCheck.js) on an empty file, and copied for each
// use. It holds the full schema, the settings row, and vehicle 1.

const STARTUP_SCRIPT = fileURLToPath(new URL("../../src/scripts/databaseStartupCheck.js", import.meta.url));
let templateFile = null;

function buildTemplate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-app-db-template-"));
  const file = path.join(dir, "template.db");
  const result = spawnSync(process.execPath, [STARTUP_SCRIPT], {
    env: { ...process.env, DATABASE_FILE: file, UPLOADS_DIR: path.join(dir, "uploads"), SEED_DEMO: "0" },
    encoding: "utf8",
    windowsHide: true,
  });

  if (result.status !== 0) {
    throw new Error(`Could not build the app database template: ${result.stderr || result.error}`);
  }

  process.once("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  return file;
}

/** Write a fresh copy of an app-made database to `filePath`. */
export function createAppDatabase(filePath) {
  templateFile ??= buildTemplate();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.copyFileSync(templateFile, filePath, fs.constants.COPYFILE_EXCL);
}
