// npm run library:archive -- (--archive | --restore | --log) [--dry-run | --apply]
//                             [--plan <csv>]... [--document-id N]... [--batch NAME] [--reason TEXT]
//
// Soft-archive documents out of the active library, or bring them back. An
// archived document leaves Ask, the planner, procedure suggestions, keyword
// search, the pickers, the Documents list, and the dashboard, but its row,
// chunks, embeddings, links, and stored PDF are not touched. Every change is
// journalled in document_archive_log (see --log).
//
//   --archive --plan track1.csv --batch track1-plant --reason "Except TMC Made"
//       archive every id in the plan's `id` column as one batch (all or nothing)
//   --restore --document-id 538            bring back one document
//   --restore --batch track1-plant         bring back a whole batch
//   --log [--batch NAME | --document-id N] print the audit log
//
// --dry-run is the default and writes nothing: the database is opened
// read-only, so not even migration 009 is applied. --apply is the only thing
// that writes. It initializes the database the way starting the app does, then
// makes the whole change in one transaction. A document already in the
// requested state is skipped, so running a plan again is a no-op, and a plan
// that names a missing document changes nothing at all.
//
// Safe while the app is running: the app's embedding cache is keyed on the
// library generation, which every change moves, so a running server stops
// returning an archived document at its next question. Take a backup first
// (npm run backup) all the same. Offline: no PDF, model, network, or key.

import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import { applyArchiveChange, listArchiveLog, planArchiveChange } from "../services/documentArchiveService.js";

const USAGE =
  "Use one of --archive, --restore, --log; then --dry-run (the default) or --apply; and --plan <csv>, --document-id N, --batch NAME, --reason TEXT.";

/**
 * @param {string[]} argv
 */
export function parseArguments(argv = []) {
  const modes = [];
  let sawApply = false;
  let sawDryRun = false;
  /** @type {{ mode: string, apply: boolean, plans: string[], documentIds: number[], batch: string|null, reason: string }} */
  const options = { mode: "", apply: false, plans: [], documentIds: [], batch: null, reason: "" };

  const valueAfter = (index, flag) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${flag} needs a value. ${USAGE}`);
    }
    return value;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--archive" || argument === "--restore" || argument === "--log") {
      modes.push(argument.slice(2));
    } else if (argument === "--apply") {
      sawApply = true;
    } else if (argument === "--dry-run") {
      sawDryRun = true;
    } else if (argument === "--plan") {
      options.plans.push(valueAfter(index, argument));
      index += 1;
    } else if (argument === "--document-id") {
      const id = Number(valueAfter(index, argument));
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error("--document-id needs a positive whole number.");
      }
      options.documentIds.push(id);
      index += 1;
    } else if (argument === "--batch") {
      options.batch = valueAfter(index, argument);
      index += 1;
    } else if (argument === "--reason") {
      options.reason = valueAfter(index, argument);
      index += 1;
    } else {
      throw new Error(`Unknown option ${argument}. ${USAGE}`);
    }
  }

  if (modes.length !== 1) {
    throw new Error(`Choose exactly one of --archive, --restore, --log. ${USAGE}`);
  }

  options.mode = modes[0];
  // Asked for both? Do the one that cannot write.
  options.apply = sawApply && !sawDryRun;

  if (options.mode === "log") {
    if (options.apply) {
      throw new Error("--log only reads; it takes no --apply.");
    }
    return options;
  }

  if (options.mode === "archive" && !options.reason.trim()) {
    throw new Error("--archive needs --reason (it is kept in the audit log).");
  }

  if (!options.plans.length && !options.documentIds.length && !(options.mode === "restore" && options.batch)) {
    throw new Error(
      options.mode === "archive"
        ? "--archive needs --plan or --document-id (a --batch only labels them)."
        : "--restore needs --plan, --document-id, or --batch."
    );
  }

  return options;
}

/** Split one CSV line, honouring quoted fields. */
function splitCsvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += character;
    }
  }

  cells.push(cell);
  return cells;
}

/**
 * The document ids in a plan CSV's `id` column (the audit's track files).
 * Quoted fields with embedded newlines are not expected in that column.
 *
 * @param {string} file
 * @returns {number[]}
 */
export function readPlanIds(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`No plan file at ${file}.`);
  }

  const lines = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  const header = splitCsvLine(lines[0] || "").map((name) => name.trim().toLowerCase());
  const column = header.indexOf("id");

  if (column === -1) {
    throw new Error(`${file} has no "id" column.`);
  }

  const ids = [];
  for (let index = 1; index < lines.length; index += 1) {
    if (!lines[index].trim()) {
      continue;
    }
    const raw = (splitCsvLine(lines[index])[column] || "").trim();
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error(`${file} line ${index + 1}: id ${JSON.stringify(raw)} is not a positive whole number.`);
    }
    ids.push(id);
  }

  return ids;
}

const count = (value) => Number(value).toLocaleString("en-US");
const plural = (value, noun) => `${count(value)} ${noun}${value === 1 ? "" : "s"}`;

/** @param {ReturnType<typeof planArchiveChange>} result */
export function formatResult(result) {
  const applied = result.applied;
  const lines = [
    applied ? "Library archive: APPLIED." : "Library archive: DRY RUN: nothing was written.",
    `Database: ${config.databaseFile}`,
    `Action: ${result.action}${result.batch ? `   Batch: ${result.batch}` : ""}${result.reason ? `   Reason: ${result.reason}` : ""}`,
  ];

  if (result.migrationPending) {
    lines.push("Note: migration 009 has not run on this database yet, so every document is active. --apply applies it first.");
  }

  const by = (status) => result.rows.filter((row) => row.status === status);
  const documents = (rows) => plural(rows.length, "document");
  const chunks = (rows) => plural(rows.reduce((sum, row) => sum + row.chunkCount, 0), "chunk");

  if (result.action === "archive") {
    const toArchive = by("archive");
    lines.push(`${applied ? "Archived" : "Would archive"}: ${documents(toArchive)} (${chunks(toArchive)})`);
    lines.push(`Already archived (left as is): ${by("already_archived").length}`);
  } else {
    const toRestore = by("restore");
    lines.push(`${applied ? "Restored" : "Would restore"}: ${documents(toRestore)} (${chunks(toRestore)})`);
    lines.push(`Not archived (left as is): ${by("not_archived").length}`);
    if (applied && toRestore.length) {
      const unchanged = toRestore.filter((row) => row.chunkDigestMatches === true).length;
      lines.push(`Chunks unchanged since archiving: ${unchanged} of ${toRestore.length}`);
      const changed = toRestore.filter((row) => row.chunkDigestMatches === false).map((row) => row.documentId);
      if (changed.length) {
        lines.push(`  Changed while archived (re-extracted?): document ${changed.join(", ")}`);
      }
    }
  }

  const missing = by("missing").map((row) => row.documentId);
  if (missing.length) {
    lines.push(`Missing (no such document): ${missing.join(", ")}`);
  }

  if (!applied && (by("archive").length || by("restore").length)) {
    lines.push("Run again with --apply to write.");
  }
  if (applied && result.action === "archive" && by("archive").length) {
    lines.push(
      result.batch
        ? `Undo: npm run library:archive -- --restore --batch ${result.batch} --apply`
        : "Undo: npm run library:archive -- --restore --document-id <id> --apply"
    );
  }

  return lines.join("\n");
}

function formatLog(entries) {
  if (!entries.length) {
    return "Library archive log: no entries.";
  }
  return [
    `Library archive log: ${count(entries.length)} ${entries.length === 1 ? "entry" : "entries"}`,
    ...entries.map(
      (entry) =>
        `${entry.createdAt}  ${entry.action.padEnd(7)} #${entry.documentId}  batch=${entry.batch ?? "-"}  source=${entry.source}  ` +
        `chunks=${entry.chunkCount}  reason=${entry.reason ?? "-"}`
    ),
  ].join("\n");
}

/** @param {string[]} argv */
export async function runCli(argv = process.argv.slice(2)) {
  /** @type {DatabaseSync | undefined} */
  let readOnly;
  /** @type {(() => void) | undefined} */
  let close;

  try {
    const options = parseArguments(argv);

    // Opening a missing path would create an empty database there; a typo in
    // DATABASE_FILE must not quietly "succeed" against nothing.
    if (!fs.existsSync(config.databaseFile)) {
      throw new Error(`No database at ${config.databaseFile}. Check DATABASE_FILE.`);
    }

    const documentIds = [...options.plans.flatMap(readPlanIds), ...options.documentIds];

    if (options.mode === "log") {
      readOnly = new DatabaseSync(config.databaseFile, { readOnly: true });
      console.log(
        formatLog(listArchiveLog(readOnly, { batch: options.batch || undefined, documentId: documentIds[0], limit: 100000 }))
      );
      return;
    }

    const request = { action: options.mode, documentIds, batch: options.batch, reason: options.reason };
    let result;

    if (options.apply) {
      // Loaded only here: importing the app's database module opens the file
      // read-write, which a dry run must never do.
      const database = await import("../database.js");
      const { initializeDatabase } = await import("../initDatabase.js");
      close = database.closeDatabase;
      initializeDatabase();
      result = applyArchiveChange(database.db, { ...request, source: "cli", withTransaction: database.withTransaction });
    } else {
      readOnly = new DatabaseSync(config.databaseFile, { readOnly: true });
      result = planArchiveChange(readOnly, request);
    }

    console.log(formatResult(result));

    if (result.rows.some((row) => row.status === "missing")) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  } finally {
    readOnly?.close();
    close?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
