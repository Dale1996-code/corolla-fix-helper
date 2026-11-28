import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// N5 P1 CLASSIFIES and P2 PERSISTS. P3 (this guard's first widening) ENFORCES
// in exactly one place: the Ask verifier's last step, which may only reject
// more. Retrieval (P4) and the Repair Planner (P6) still enforce nothing.
//
// So the tagger may be used by its own read-only diagnostic scripts, by the
// code that WRITES each chunk's scope, and by the applicability check the Ask
// verifier calls; the scope columns may be read only to hand that check a
// chunk's stored entry scope. This guard reads source text only (it never
// imports a module), and fails the moment any other server module --
// retrieval, the embedding cache, the planner, a route -- references the
// tagger, the check, the persisted-scope module, or the scope columns. When P4
// or P6 lands, extend the allow lists in the same change that wires it in.
//
// applicabilityScopeNotRead.test.js is the runtime half: it fills the columns
// with another engine's scope and proves retrieval, the planner, and what the
// model is shown do not change, and that Ask's verdict changes only through a
// stored scope written by the current tagger version.

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(serverRoot, "src");

// Who may reference the tagger: itself, its read-only scripts, and the module
// that turns its output into column values.
const TAGGER_ALLOWED = new Set([
  "services/applicabilityScope.js",
  "scripts/diagnoseApplicability.js",
  "scripts/checkApplicabilityLabels.js",
  "services/chunkScopePersistence.js",
  "services/evidenceApplicability.js",
]);

// Who may run the applicability CHECK (N5 P3): the check itself and the Ask
// verifier. Not the planner (P6) and not retrieval (P4).
const CHECK_ALLOWED = new Set(["services/evidenceApplicability.js", "services/askEvidenceContract.js"]);

// Who may load a chunk's stored entry scope for that check: the loader and the
// Ask core, which hands it to the verifier after retrieval is done.
const ENTRY_SCOPE_LOADER_ALLOWED = new Set(["services/chunkEntryScopeService.js", "services/aiAnswerService.js"]);

// Who may compute a scope to STORE: the chunk rebuild and the backfill.
const PERSISTENCE_ALLOWED = new Set([
  "services/chunkScopePersistence.js",
  "services/documentChunkService.js",
  "services/applicabilityBackfill.js",
]);

// Who may name the columns: the migration that adds them, the code that writes
// them, and the one loader that reads them for the Ask verifier. The backfill reads `scope_version` only to find chunks still
// to tag (that is what makes it resumable) and never acts on a scope's value.
const COLUMN_ALLOWED = new Set([
  "initDatabase.js",
  "services/chunkScopePersistence.js",
  "services/documentChunkService.js",
  "services/applicabilityBackfill.js",
  "scripts/backfillApplicability.js",
  "services/chunkEntryScopeService.js",
]);
const SCOPE_COLUMN = /\b(?:scope_at_start|scope_version)\b/;

function listSourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(full);
    }
    return entry.name.endsWith(".js") ? [full] : [];
  });
}

const sources = listSourceFiles(srcRoot).map((file) => ({
  file: path.relative(srcRoot, file).split(path.sep).join("/"),
  text: fs.readFileSync(file, "utf8"),
}));

function referencing(matches) {
  return sources.filter(({ text }) => matches(text)).map(({ file }) => file);
}

test("only the tagger, its read-only scripts, and the scope writer reference applicabilityScope", () => {
  const unexpected = referencing((text) => text.includes("applicabilityScope")).filter(
    (file) => !TAGGER_ALLOWED.has(file)
  );

  assert.deepEqual(
    unexpected,
    [],
    `only the Ask verifier's applicability check enforces scope (N5 P3), but these modules reference the tagger: ${unexpected.join(", ")}`
  );
});

test("only the Ask verifier runs the applicability check (N5 P3; not retrieval, not the planner)", () => {
  const unexpected = referencing((text) => text.includes("evidenceApplicability")).filter(
    (file) => !CHECK_ALLOWED.has(file)
  );

  assert.deepEqual(
    unexpected,
    [],
    `retrieval (N5 P4) and the planner (N5 P6) do not enforce applicability yet, but these modules reference the check: ${unexpected.join(", ")}`
  );
});

test("only the Ask core loads a chunk's stored entry scope", () => {
  const unexpected = referencing((text) => text.includes("chunkEntryScopeService")).filter(
    (file) => !ENTRY_SCOPE_LOADER_ALLOWED.has(file)
  );

  assert.deepEqual(
    unexpected,
    [],
    `the stored scope reaches the Ask verifier only, but these modules load it: ${unexpected.join(", ")}`
  );
});

test("only the chunk rebuild and the backfill use the persisted-scope module", () => {
  const unexpected = referencing((text) => text.includes("chunkScopePersistence")).filter(
    (file) => !PERSISTENCE_ALLOWED.has(file)
  );

  assert.deepEqual(
    unexpected,
    [],
    `only the chunk rebuild and the backfill may compute a stored scope, but these modules use it: ${unexpected.join(", ")}`
  );
});

test("nothing outside the migration and the writers names the scope columns", () => {
  const unexpected = referencing((text) => SCOPE_COLUMN.test(text)).filter((file) => !COLUMN_ALLOWED.has(file));

  assert.deepEqual(
    unexpected,
    [],
    `scope_at_start / scope_version are read only by the Ask verifier's loader (N5 P3), but these modules name them: ${unexpected.join(", ")}`
  );
});

// `SELECT *` or `alias.*` would read the new columns without naming them. No
// module does it today; this keeps the column-name check above from being
// sidestepped.
test("no module selects every column of document_chunks", () => {
  const offenders = sources
    .filter(({ text }) => text.includes("document_chunks"))
    .filter(({ text }) => {
      if (/\bSELECT\s+(?:DISTINCT\s+)?\*/i.test(text)) {
        return true;
      }
      const aliases = new Set(["document_chunks"]);
      for (const match of text.matchAll(/\bdocument_chunks\s+(?:AS\s+)?([A-Za-z_]\w*)/gi)) {
        aliases.add(match[1]);
      }
      return [...aliases].some((alias) => new RegExp(`(?<![\\w.])${alias}\\.\\*`).test(text));
    })
    .map(({ file }) => file);

  assert.deepEqual(
    offenders,
    [],
    `select the document_chunks columns you need by name; these modules select all of them: ${offenders.join(", ")}`
  );
});

test("the guard watches the modules that would enforce", () => {
  // If a rename moved one of these, the guard above would silently stop
  // covering it; pin that the enforcement points still exist where it looks.
  for (const file of [
    "services/chunkRetrievalService.js",
    "services/chunkEmbeddingService.js",
    "services/askEvidenceContract.js",
    "services/aiAnswerService.js",
    "services/evidenceApplicability.js",
    "services/chunkEntryScopeService.js",
    "services/agent/repairTools.js",
    "services/agent/repairPlanEvidenceContract.js",
    "routes/ask.js",
    "routes/repairPlan.js",
  ]) {
    assert.ok(fs.existsSync(path.join(srcRoot, file)), `${file} moved; re-point this guard`);
  }
});
