// npm run library:archive -- (--archive | --restore | --log) [--dry-run | --apply]
//                             [--plan <csv>]... [--document-id N]... [--batch NAME]
//                             [--operation ID] [--reason TEXT]
//
// Soft-archive documents out of the active library, or bring them back. An
// archived document leaves Ask, the planner, procedure suggestions, keyword
// search, the pickers, the Documents list, and the dashboard, but its row,
// chunks, embeddings, links, and stored PDF are not touched. Every change is
// journalled in document_archive_log (see --log).
//
//   --archive --plan track1.csv --batch track1-plant --reason "Except TMC Made"
//       archive every id in the plan's `id` column as one run (all or nothing)
//   --restore --operation op-...           undo exactly one run (the printed Undo)
//   --restore --document-id 538            bring back one document
//   --restore --batch track1-plant         bring back EVERY document archived
//                                          under that label, by any run
//   --log [--batch NAME | --operation ID | --document-id N]   print the audit log
//
// --dry-run is the default and writes nothing: the database is opened
// read-only, so not even a migration is applied. --apply is the only thing that
// writes, in this order:
//
//   1. the plan is read and checked on a READ-ONLY connection: a malformed plan
//      CSV, or a plan naming a missing document, is refused here, before the
//      database is opened for writing, so a refused plan changes no byte (not
//      even a pending migration);
//   2. a plan with nothing to change stops here too;
//   3. the database is initialized the way starting the app does (any pending
//      migration runs, and the output names it);
//   4. the change is planned AGAIN and applied in one transaction, so what is
//      checked is what is written even if the library changed since step 1.
//
// A document already in the requested state is skipped, so running a plan again
// is a no-op. Each applied run gets its own operation id, and the Undo it prints
// reverses that run only, even when another run used the same --batch label.
//
// Safe while the app is running: the app's embedding cache is keyed on the
// library generation, which every change moves, and the AI features re-check
// their sources before answering. Take a backup first (npm run backup) all the
// same. Offline: no PDF, model, network, or key.

import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import { applyArchiveChange, listArchiveLog, planArchiveChange } from "../services/documentArchiveService.js";

const USAGE =
  "Use one of --archive, --restore, --log; then --dry-run (the default) or --apply; and --plan <csv>, --document-id N, --batch NAME, --operation ID, --reason TEXT.";

/**
 * @param {string[]} argv
 */
export function parseArguments(argv = []) {
  const modes = [];
  let sawApply = false;
  let sawDryRun = false;
  /** @type {{ mode: string, apply: boolean, plans: string[], documentIds: number[], batch: string|null, operation: string|null, reason: string }} */
  const options = { mode: "", apply: false, plans: [], documentIds: [], batch: null, operation: null, reason: "" };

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
      const raw = valueAfter(index, argument);
      if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
        throw new Error("--document-id needs a positive whole number.");
      }
      options.documentIds.push(Number(raw));
      index += 1;
    } else if (argument === "--batch") {
      options.batch = valueAfter(index, argument);
      index += 1;
    } else if (argument === "--operation") {
      options.operation = valueAfter(index, argument);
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

  if (options.mode === "archive" && options.operation) {
    throw new Error("--operation selects a run to restore; --archive takes --plan or --document-id.");
  }

  const selectors = [options.plans.length + options.documentIds.length > 0, Boolean(options.operation), Boolean(options.batch)];
  if (options.mode === "restore" && selectors.filter(Boolean).length > 1) {
    throw new Error(
      "--restore takes one of: --plan / --document-id (those documents), --operation (one run), or --batch (the whole label)."
    );
  }

  if (!options.plans.length && !options.documentIds.length && !(options.mode === "restore" && (options.batch || options.operation))) {
    throw new Error(
      options.mode === "archive"
        ? "--archive needs --plan or --document-id (a --batch only labels them)."
        : "--restore needs --plan, --document-id, --operation, or --batch."
    );
  }

  return options;
}

/**
 * Split CSV text into records (RFC 4180): fields separated by commas, records
 * by CRLF or LF; a field in double quotes may hold commas, line breaks, and
 * doubled quotes. Anything else is malformed and refused: an unterminated
 * quote, a quote inside an unquoted field, text after a closing quote, a lone
 * carriage return. Each record carries the physical line it starts on.
 *
 * @param {string} text
 * @returns {Array<{ fields: string[], line: number, blank: boolean }>}
 */
function readCsvRecords(text) {
  /** @type {Array<{ fields: string[], line: number, blank: boolean }>} */
  const records = [];
  let index = 0;
  let line = 1;
  const length = text.length;

  while (index < length) {
    const startLine = line;
    const fields = [];
    let quotedAny = false;

    for (;;) {
      let field = "";

      if (text[index] === '"') {
        quotedAny = true;
        const openedOn = line;
        index += 1;
        for (;;) {
          if (index >= length) {
            throw new Error(`the quoted field opened on line ${openedOn} is never closed`);
          }
          const character = text[index];
          if (character === '"') {
            if (text[index + 1] === '"') {
              field += '"';
              index += 2;
              continue;
            }
            index += 1;
            break;
          }
          if (character === "\n") {
            line += 1;
          }
          field += character;
          index += 1;
        }
        if (index < length && text[index] !== "," && text[index] !== "\n" && text[index] !== "\r") {
          throw new Error(`line ${line} has text after a closing quote`);
        }
      } else {
        while (index < length && text[index] !== "," && text[index] !== "\n" && text[index] !== "\r") {
          if (text[index] === '"') {
            throw new Error(`line ${line} has a quote inside an unquoted field`);
          }
          field += text[index];
          index += 1;
        }
      }

      fields.push(field);

      if (index >= length) {
        break;
      }
      if (text[index] === ",") {
        index += 1;
        continue;
      }
      if (text[index] === "\r") {
        if (text[index + 1] !== "\n") {
          throw new Error(`line ${line} has a carriage return that does not end the line`);
        }
        index += 1;
      }
      // "\n": end of this record.
      index += 1;
      line += 1;
      break;
    }

    records.push({ fields, line: startLine, blank: !quotedAny && fields.length === 1 && fields[0] === "" });
  }

  return records;
}

/**
 * The document ids in a plan CSV's `id` column (the audit's track files), in
 * file order. Refuses the whole plan -- nothing is archived from it -- when the
 * CSV is malformed, the `id` column is missing or appears twice, a record has a
 * different number of fields from the header, an id is not a plain positive
 * whole number (no sign, decimal point, exponent, hex, or leading zero), an id
 * repeats, or there are no ids at all. A completely empty line is skipped.
 *
 * @param {string} text
 * @param {string} label the plan's name, for messages
 * @returns {number[]}
 */
export function parsePlanCsv(text, label) {
  const fail = (detail) => new Error(`Plan ${label}: ${detail}. Nothing was archived or restored from it.`);
  let records;

  try {
    records = readCsvRecords(String(text).replace(/^\uFEFF/, ""));
  } catch (error) {
    throw fail(error.message);
  }

  const [header, ...rows] = records.filter((record) => !record.blank);

  if (!header) {
    throw fail("the file is empty");
  }

  const names = header.fields.map((name) => name.trim().toLowerCase());
  const idColumns = names.flatMap((name, column) => (name === "id" ? [column] : []));

  if (idColumns.length !== 1) {
    throw fail(idColumns.length ? 'it has more than one "id" column' : 'it has no "id" column');
  }

  const [column] = idColumns;
  const ids = [];
  const firstLine = new Map();

  for (const row of rows) {
    if (row.fields.length !== names.length) {
      throw fail(`the record on line ${row.line} has ${row.fields.length} fields, the header has ${names.length}`);
    }

    const raw = row.fields[column].trim();

    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      throw fail(`the id on line ${row.line}, ${JSON.stringify(raw)}, is not a positive whole number`);
    }

    const id = Number(raw);

    if (firstLine.has(id)) {
      throw fail(`document ${id} is listed twice (lines ${firstLine.get(id)} and ${row.line})`);
    }

    firstLine.set(id, row.line);
    ids.push(id);
  }

  if (!ids.length) {
    throw fail("it lists no document ids");
  }

  return ids;
}

/**
 * @param {string} file
 * @returns {number[]}
 */
export function readPlanIds(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`No plan file at ${file}.`);
  }

  return parsePlanCsv(fs.readFileSync(file, "utf8"), file);
}

const count = (value) => Number(value).toLocaleString("en-US");
const plural = (value, noun) => `${count(value)} ${noun}${value === 1 ? "" : "s"}`;

/**
 * @param {ReturnType<typeof planArchiveChange> & { migrationsApplied?: string[], nothingToChange?: boolean }} result
 */
export function formatResult(result) {
  const applied = result.applied;
  const lines = [
    applied
      ? "Library archive: APPLIED."
      : result.rows.some((row) => row.status === "missing")
        ? "Library archive: REFUSED: nothing was written."
        : result.nothingToChange
        ? "Library archive: --apply found nothing to change, so nothing was written."
        : "Library archive: DRY RUN: nothing was written.",
    `Database: ${config.databaseFile}`,
    `Action: ${result.action}${result.batch ? `   Batch: ${result.batch}` : ""}${result.operation ? `   Operation: ${result.operation}` : ""}${
      result.reason ? `   Reason: ${result.reason}` : ""
    }`,
  ];

  if (result.migrationsApplied?.length) {
    lines.push(`Migrations applied first: ${result.migrationsApplied.join(", ")}`);
  }

  if (result.migrationPending && !applied) {
    lines.push("Note: migration 009 has not run on this database yet, so every document is active. --apply applies it first.");
  }

  const by = (status) => result.rows.filter((row) => row.status === status);
  const documents = (rows) => plural(rows.length, "document");
  const chunks = (rows) => plural(rows.reduce((sum, row) => sum + row.chunkCount, 0), "chunk");
  const changing = result.action === "archive" ? by("archive") : by("restore");

  if (result.action === "archive") {
    lines.push(`${applied ? "Archived" : "Would archive"}: ${documents(changing)} (${chunks(changing)})`);
    lines.push(`Already archived (left as is): ${by("already_archived").length}`);
  } else {
    lines.push(`${applied ? "Restored" : "Would restore"}: ${documents(changing)} (${chunks(changing)})`);
    lines.push(`Not archived (left as is): ${by("not_archived").length}`);
    if (applied && changing.length) {
      const unchanged = changing.filter((row) => row.chunkDigestMatches === true).length;
      lines.push(`Chunks unchanged since archiving: ${unchanged} of ${changing.length}`);
      const changed = changing.filter((row) => row.chunkDigestMatches === false).map((row) => row.documentId);
      if (changed.length) {
        lines.push(`  Changed while archived (re-extracted?): document ${changed.join(", ")}`);
      }
    }
  }

  // The exact documents this run changes (or would), so a preview can be
  // checked id by id against the plan.
  if (changing.length) {
    lines.push(`Document ids: ${changing.map((row) => row.documentId).join(", ")}`);
  }

  const missing = by("missing").map((row) => row.documentId);
  if (missing.length) {
    lines.push(`Missing (no such document): ${missing.join(", ")}`);
    lines.push("Refused: the plan names a document that does not exist, so nothing was written and no migration was applied.");
  }

  if (!applied && !missing.length && changing.length) {
    lines.push("Run again with --apply to write.");
  }

  if (applied && result.action === "archive" && result.operationId) {
    lines.push(`Operation: ${result.operationId}`);
    lines.push(`Undo: npm run library:archive -- --restore --operation ${result.operationId} --apply`);
    if (result.batch) {
      lines.push(`(--restore --batch ${result.batch} restores every document archived under that label, by any run.)`);
    }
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
        `${entry.createdAt}  ${entry.action.padEnd(7)} #${entry.documentId}  operation=${entry.operationId ?? "-"}  batch=${entry.batch ?? "-"}  ` +
        `source=${entry.source}  chunks=${entry.chunkCount}  reason=${entry.reason ?? "-"}`
    ),
  ].join("\n");
}

/** Migration names recorded in a database, or [] when it has none yet. */
function recordedMigrations(database) {
  const hasTable = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  return hasTable ? database.prepare("SELECT name FROM schema_migrations ORDER BY name").all().map((row) => String(row.name)) : [];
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

    // Plans are parsed before any database is opened at all.
    const documentIds = [...options.plans.flatMap(readPlanIds), ...options.documentIds];

    readOnly = new DatabaseSync(config.databaseFile, { readOnly: true });

    if (options.mode === "log") {
      console.log(
        formatLog(
          listArchiveLog(readOnly, {
            batch: options.batch || undefined,
            operation: options.operation || undefined,
            documentId: documentIds[0],
            limit: 100000,
          })
        )
      );
      return;
    }

    const request = {
      action: options.mode,
      documentIds,
      batch: options.batch,
      operation: options.operation,
      reason: options.reason,
    };

    // Step 1 (dry run and --apply alike): plan on the read-only connection.
    const preview = planArchiveChange(readOnly, request);
    const refused = preview.rows.some((row) => row.status === "missing");
    const nothingToDo = !preview.rows.some((row) => row.status === "archive" || row.status === "restore");

    if (!options.apply || refused || nothingToDo) {
      console.log(formatResult({ ...preview, nothingToChange: options.apply && !refused }));
      if (refused) {
        process.exitCode = 1;
      }
      return;
    }

    const migrationsBefore = new Set(recordedMigrations(readOnly));
    readOnly.close();
    readOnly = undefined;

    // Steps 3 and 4. Loaded only here: importing the app's database module
    // opens the file read-write, which a dry run or a refused plan must never do.
    const database = await import("../database.js");
    const { initializeDatabase } = await import("../initDatabase.js");
    close = database.closeDatabase;
    initializeDatabase();
    const migrationsApplied = recordedMigrations(database.db).filter((name) => !migrationsBefore.has(name));

    try {
      const result = applyArchiveChange(database.db, { ...request, source: "cli", withTransaction: database.withTransaction });
      console.log(formatResult({ ...result, migrationsApplied }));
    } catch (error) {
      // Only reachable if the library changed between the check and the write
      // (a document deleted meanwhile). The change itself rolled back; say so,
      // and say which migrations did run.
      if (migrationsApplied.length) {
        error.message += ` (Migrations applied before the change was refused: ${migrationsApplied.join(", ")}.)`;
      }
      throw error;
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
