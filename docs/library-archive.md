# Library soft archive

Take documents out of the active library without deleting anything, and put them back exactly. This
was built for the vehicle-specific cleanup of the document library (other-plant and other-engine
diagrams, exact duplicates, equipment the car does not have). It is server-side and command-line
only for now; the Documents-page controls come in a separate change.

## What archiving does

| | Archived document |
| --- | --- |
| Ask AI, Repair Planner, procedure suggestions | **Never shown.** Keyword retrieval, the embedding cache, and hybrid retrieval all skip it, so it can never be retrieved, cited, or verified against as evidence. A request already in progress when it is archived is **discarded** if the model was shown it (see "Requests in progress") |
| Documents list (`GET /api/documents`), keyword search, record pickers, dashboard | Left out (the list shows it with `?archived=only` or `all`) |
| Row, chunks, embeddings, N5 scope columns, tags, summaries | **Unchanged** |
| Stored PDF | **Unchanged**, still in `UPLOADS_DIR` and in every backup |
| Symptom / procedure links, checklist and repair-history provenance | **Unchanged**. They keep pointing at it, and `GET /api/documents/:id` and `/file` still open it |
| Uploading or importing the same bytes again | Refused as a duplicate of the *archived* document (`409` / import skip), including an older upload with no stored fingerprint. It is never reactivated or copied |

Only `documents.archived_at`, `archived_reason`, and `archive_batch` change. Every change is
journalled in `document_archive_log`, with a digest of the document's chunk rows that restore
re-checks and the **operation id** of the run that made it.

## The command

`npm run library:archive -- <mode> [--dry-run | --apply] [options]`. `--dry-run` is the default: it
opens the database **read-only** and writes nothing, not even a migration.

```powershell
# What would archiving the Track 1 list do? Lists every document id it would change.
npm run library:archive -- --archive --plan "C:\path\track1-incompatible-high.csv" --batch track1-plant --reason "Other plant (Except TMC / NUMMI)"
```

```powershell
# Do it: one transaction, all or nothing. Prints the run's operation id and its Undo.
npm run library:archive -- --archive --apply --plan "C:\path\track1-incompatible-high.csv" --batch track1-plant --reason "Other plant (Except TMC / NUMMI)"
```

```powershell
# Undo exactly one run: the command the run printed.
npm run library:archive -- --restore --apply --operation op-20261130T120000Z-1a2b3c4d
```

```powershell
# Bring back one document.
npm run library:archive -- --restore --apply --document-id 538
```

```powershell
# Bring back EVERY document archived under a label, by any run.
npm run library:archive -- --restore --apply --batch track1-plant
```

```powershell
# The audit log, for a batch, an operation, or one document.
npm run library:archive -- --log --batch track1-plant
```

- `--plan` reads the `id` column of a CSV, such as the cleanup track files. It can be repeated and
  combined with `--document-id`. The file is read as CSV **records** (RFC 4180): a quoted field may
  hold commas, doubled quotes, and line breaks, and none of that becomes another id. The whole plan
  is refused, before the database is opened, when the CSV is malformed (an unterminated quote, a
  quote inside an unquoted field, text after a closing quote, a lone carriage return), when the `id`
  column is missing or appears twice, when a record's field count differs from the header's, when
  an id is not a plain positive whole number (no sign, decimal point, exponent, hex, or leading
  zero), when an id repeats, or when there are no ids.
- `--archive` needs `--reason`.
- Every run prints `Document ids:`, the exact documents it changes (or would).
- `--apply` checks the plan on a **read-only** connection first. A plan naming a document that does
  not exist is `REFUSED`: nothing is written, **no migration runs**, and the command exits 1. A plan
  with nothing to change also writes nothing. Only then is the database initialized like app
  start-up (the output names any migration that ran, `Migrations applied first: …`), and the change
  is planned again and applied inside one transaction.
- A document already in the requested state is skipped, so a run can be repeated safely.
- **Undo is exact.** Each run gets its own operation id. `--restore --operation <id>` brings back
  only the documents that run archived and that are still archived *by it*: an earlier run that
  used the same `--batch` label is left alone, and so is a document a later run archived again.
  `--restore --batch <label>` remains the deliberate whole-label restore. A restore takes document
  ids, an operation, or a batch: one of them.
- The restore output says whether each document's chunks are byte-identical to when it was
  archived. A difference means the document was re-extracted while archived.

**Before `--apply` on the real library:** run `npm run backup -- "<folder>"`. Archiving is reversible
on its own, but a backup also covers mistakes outside it. Rehearse first on a `VACUUM INTO` copy
by pointing `DATABASE_FILE` at the copy.

## It is safe while the app is running

The server keeps every embedded chunk in memory. That cache is keyed on the **library generation**,
the largest id in `document_archive_log`. Each archive or restore appends a row in the same
transaction as the change, so a running server reloads the cache at its next question and never
serves an archived chunk, even when the change came from the command in another process.

Keyword retrieval reads SQLite directly every time and needs nothing extra.

Starting the app while the command initializes the same database is safe too: each migration
re-checks, after taking the write lock, whether another process has just applied it
(`runMigration` in `initDatabase.js`).

### Requests in progress

A request that is waiting on a model when the command archives a document follows one rule, in
`documentArchiveService.js` ("Consistency boundary"):

- **Retrieval** re-reads the active set after each wait. The embedding cache is read *after* the
  query is embedded, and after a rerank any candidate whose document was archived meanwhile is
  dropped (the freed slots are refilled from the rest of the pool). What retrieval returns is the
  active library as of its last synchronous step. A document *restored* while the query is
  embedded is searched; one restored during a rerank is not added, since that would need another
  paid rerank.
- **Ask, the Repair Planner, and procedure suggestions** check **every** document whose passages
  the model was shown (cited or not) after the model returns, and before anything is verified,
  scored, saved, or sent (`assertSourcesActive`). If one was archived, the whole result is
  discarded, because dropping its citation would keep its influence on the text. The owner sees
  "A document this answer was based on was archived while the answer was being prepared, so the
  answer was discarded. Please try again." Nothing calls the model again on its own.
  - Ask and suggestions answer `409` with that message.
  - The planner checks after every model turn, so no further paid turn is spent, and once more
    before readiness, the plan run, and the checklist draft are built. Its `error` frame carries
    `code: "planner_sources_changed"`, `reason: "sources_archived"`.
- **The boundary:** the check reads the database, not a cache, so an archive committed by any
  process before the check is seen. One committed after it is treated like an archive made after
  the answer was delivered: archiving never recalls an answer already shown.

## Backups and restores

- Archive state is in the database, so every backup carries it with the archived documents' rows,
  chunks, embeddings, and PDFs.
- Restoring an older backup gives the archive state **of that backup**: anything archived since
  comes back as active. Re-apply those batches; the CSVs and the log say which.

## How it is enforced

- **One predicate:** `ACTIVE_DOCUMENT_SQL` in `server/src/services/documentArchiveService.js`. It is
  used by the three retrieval queries (`chunkRetrievalService.js` keyword ×2,
  `chunkEmbeddingService.js` cache), the document list builder, document search, and the dashboard.
- **Tools that mirror retrieval** use `activeDocumentSqlFor`, which also reads a snapshot taken
  before migration 009 (as "everything active"): the planner corpus survey and the refusal-case
  preconditions (`negativeCorpusPreconditions.js`).
- **Guard:** `server/test/documentArchiveCoverage.test.js` fails if:
  - a new source file reads `document_chunks` without being listed and justified, in
    `CHUNK_READERS` or in `CHUNK_ID_READERS` (below);
  - a file in `CHUNK_ID_READERS` has any chunk query that is not exactly "columns from
    `document_chunks` where `id` is one of the given ids";
  - a retrieval join drops the predicate.
- **Exact restore:** the digest covers chunk id, page, index, text, embedding bytes, and embedding
  version. It deliberately leaves out the N5 scope columns, which are derived and may be
  re-backfilled while a document is archived.
- **Duplicates:** upload and bulk import share one lookup, `findDocumentByFileMd5` in
  `documentService.js`. It looks at `file_md5` first and, when no active document holds it, at the
  few older documents migration 007 had to leave without one (their identical twin took the
  unique value). Their files are compared by size, then hashed. Nothing is written to those rows.

## Not done here, on purpose

- No Documents-page UI. That is the second change.
- Backfills keep processing archived chunks:
  - `embed:backfill` re-embeds them after a model change (a few cents), so restore stays instant;
  - `backfill:applicability` tags them.
- Read-only diagnostics (`diagnose:document-health`, `diagnose:zero-chunks`,
  `diagnose:applicability`, `analyze:ocr-quality`) still read every stored document. Their reports
  describe the stored library, not the active one.
- No disk is freed: archived PDFs stay in `UPLOADS_DIR`. Permanent deletion remains `DELETE
  /api/documents/:id`, a separate decision.

## Integration with N5 (applicability)

- **No code overlap with PR #210.**
  - #210 reads stored scope by chunk id for chunks that retrieval already returned, so an archived
    chunk never reaches it.
  - This change touches none of #210's files except shared docs (`CLAUDE.md`, `DATA_MODEL.md`,
    `docs/api.md`). Merge conflicts there are textual.
- **One integration step (not a blocker for this change on its own):** #210 adds
  `services/chunkEntryScopeService.js`, a new reader of `document_chunks`, so the coverage guard
  fails on the *combined* branch until that file is listed. When N5 is rebased onto main:
  1. list it in **`CHUNK_ID_READERS`**, not `CHUNK_READERS`. The guard then checks its query's shape:
     its one query, `SELECT id, scope_at_start, scope_version FROM document_chunks WHERE id IN (…)`,
     passes (checked against #210 at `6c787be`), and a later edit that widened it would fail;
  2. add a test that an Ask run never hands `loadChunkEntryScopes` the id of an archived document's
     chunk: archive a document mid-request as `documentArchiveConsistency.test.js` does, and assert
     on the ids the loader receives.
  The guard is not loosened for this: `CHUNK_READERS` stays an explicit list, and
  `CHUNK_ID_READERS` is stricter than it.
- **The N5 guards still hold** (`applicabilityNotEnforced.test.js`, `applicabilityScopeNotRead.test.js`).
  The archive reads no scope column; its digest names its columns.
- **Migration numbers:** 009 is taken by the archive. Anything N5 adds is 010 or later.
- **Measurements:** N5's real-library sweeps (`diagnose:applicability`, the corpus-impact and
  chunk-boundary tools) read all stored chunks. After the cleanup is applied, compare code versions
  on the same snapshot, and note whether a number covers the active library or the whole stored
  one. An `--active-only` switch for those tools is a possible N5 follow-up; it is not built here.
- **Baselines:**
  - The pre-cleanup library is preserved as a snapshot outside the repository. Every eval run
    before the cleanup used it.
  - On that snapshot (no migration 009), the survey and preconditions behave exactly as before
    this change.
  - Re-baseline the paid evals once, after the cleanup is applied, so a later difference is code,
    not library.
- **P4** ("drop other-variant chunks before diversity") becomes mostly unnecessary once the
  other-variant documents are archived. The row-level cases inside kept documents remain N5's job.

## Independent review and remediation (2026-11-30)

An independent Codex review of the first version (`e6fa1ae`) confirmed seven findings. Each was
reproduced here with a test that failed before its fix; all used synthetic documents and throwaway
databases, and no paid API.

| # | Finding | Root cause | Correction | Regression tests |
| --- | --- | --- | --- | --- |
| 1 | Retrieval returned a document archived while it waited on the query embedding or the reranker | The embedding cache was read before the wait, and rerank candidates were used as returned after it | Read the cache after the embedding wait; drop candidates archived during the rerank wait | `documentArchiveConsistency.test.js`: archive during embedding, during rerank, restore during embedding, positive control |
| 2 | Ask (both modes), the planner, and suggestions (including the fallback) published results from a document archived while the model ran | Replies were verified against the passages loaded before the wait | One shared check of every shown document after each model wait, before verifying, scoring, saving, or sending; discard and ask the owner to retry | Same file: Ask evidence (cited and shown-not-cited), Ask legacy, `POST /api/ask` 409, planner per-turn and final checks, suggestions model and fallback, the suggestions route's 409, positive controls |
| 3 | A quoted newline in a plan CSV became a second archived id | The plan was split into lines before quotes were read | An RFC 4180 record parser that refuses malformed or ambiguous plans; previews list exact ids | `documentArchiveCliSafety.test.js`: the review's reproduction, valid CSV forms, 17 malformed or ambiguous plans |
| 4 | Same bytes re-uploaded or re-imported as a new active document after the fingerprint holder was deleted | Migration 007 left one of two identical older uploads without `file_md5`, and duplicate checks read `file_md5` only | Upload and import share a lookup that also checks unfingerprinted documents by size, then hash | `documentArchiveLegacyDuplicate.test.js`: the review's migrate, archive, delete, re-upload and re-import sequence, restore control |
| 5 | A refused plan still migrated the database; app start-up and the CLI racing on a migration failed | `--apply` initialized before validating; the "already applied?" check ran before the write lock | Validate on a read-only connection first; re-check each migration under the lock | `documentArchiveCliSafety.test.js` (migration-007 copy byte-identical; migrations named), `migrationConcurrency.test.js` (another process migrates inside the window) |
| 6 | Undo restored documents from an earlier run with the same batch label | Undo restored by batch label | A per-run operation id in the log; Undo restores by operation, and only documents still archived by that run | `documentArchiveCliSafety.test.js`: same label twice, an old Undo after a re-archive, repeated cycles |
| 7 | The coverage guard fails when combined with #210's scope reader | The new reader is not in the guard's list | Integration requirement, not a blocker for this change alone: the stricter `CHUNK_ID_READERS` category and the step above | `documentArchiveCoverage.test.js`: the shape check accepts #210's exact query and rejects six ways of selecting chunks |

Each protection was also removed on purpose, one at a time, and a test failed every time (17 of 17).

Remaining limits:

- An archive committed after a request's final check is not recalled (the boundary above).
- A document restored during a rerank is not added to that search.
- A planner run that saw an archived source fails as a whole; the owner starts it again.
- Upload and import read the PDFs of documents without a fingerprint whose size matches the upload
  (none, in practice; 7 such documents exist in the owner's library).
- `operation_id` was added to migration 009, which has not run on the live library. A throwaway
  copy migrated by the first version has the log without it; recreate such a copy.
- The `beforeMigration` option of `initializeDatabase` exists only so a test can open the race
  window deterministically.
