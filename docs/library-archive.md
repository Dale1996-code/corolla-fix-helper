# Library soft archive

Take documents out of the active library without deleting anything, and put them back exactly. This
was built for the vehicle-specific cleanup of the document library (other-plant and other-engine
diagrams, exact duplicates, equipment the car does not have). It is server-side and command-line
only: a Documents-page interface is deferred indefinitely, until it becomes a practical need (owner
decision, 2026-12-01; roadmap N10). The archive and restore API endpoints stay, so it can be built
later without server changes.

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
re-checks and the **operation id** of the run that made it. A permanent delete is journalled there
too (migration 010), so the log records every way a document leaves or returns to the library.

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
- **The whole request is validated before any database is opened**, by the same function the
  preview and the write use (`validateArchiveRequest`): plan CSVs, ids, the batch name, the operation
  id, and the reason (required to archive, at most 500 characters). A dry run therefore refuses
  exactly what `--apply` would.
- `--apply` then plans on a **read-only** connection. A plan naming a document that does not exist
  is `REFUSED` and a plan with nothing to change stops; either way nothing is written, and the
  command exits 1 on a refusal.
- **The archive command never upgrades a database.** On a database that is not on the archive
  schema (migrations 009 and 010) `--apply` is `REFUSED` with nothing written, and says to start
  the app once against it. The schema is checked before anything is reported as done, so even a
  request with nothing to change is refused there rather than reported as a successful no-op. An
  archive request, accepted or refused, can never change the schema. (Starting the app upgrades a
  database; so do the scripts that initialize one on `--apply`, such as `backfill:applicability`
  and `recover:zero-chunks`.)
- On a database that is not at migration 010, `--restore --operation` (an Undo) and
  `--log --operation` fail with that upgrade message, because operation ids do not exist there yet.
  `--log` on its own still lists the older history, with no operation ids.
- Only then is the change planned again and applied inside one transaction.
- A document already in the requested state is skipped, so a run can be repeated safely.
- **Undo is exact.** Each run gets its own operation id. `--restore --operation <id>` brings back
  only the documents that run archived and that are still archived *by it*: an earlier run that
  used the same `--batch` label is left alone, and so is a document a later run archived again.
  `--restore --batch <label>` remains the deliberate whole-label restore. A restore takes document
  ids, an operation, or a batch: one of them.
- The restore output says whether each document's chunks are byte-identical to when it was
  archived. A difference means the document was re-extracted while archived.

**Before `--apply` on the real library:** run `npm run backup -- "<folder>"`, then start this build
of the app once (it applies migrations 008 to 010). Archiving is reversible on its own, but a backup
also covers mistakes outside it. Rehearse first on a `VACUUM INTO` copy: point `DATABASE_FILE` at
the copy and start the app against it once to upgrade it.

## It is safe while the app is running

The server keeps every embedded chunk in memory. That cache is keyed on the **library generation**,
the largest id in `document_archive_log`. Each archive, restore, or permanent delete appends a row
in the same transaction as the change, so a running server reloads the cache at its next question
and never serves an archived or deleted chunk, even when the change came from another process.

Keyword retrieval reads SQLite directly every time and needs nothing extra.

The command never initializes a database, so it cannot race app start-up over a migration. Each
migration also re-checks, after taking the write lock, whether another process has just applied it
(`runMigration` in `initDatabase.js`), which covers the app racing any other script that does
initialize (the backfills).

### Requests in progress

Ask, the Repair Planner, and procedure suggestions read evidence, wait on a model, then publish.
Another process can commit at any moment in between: synchronous JavaScript does not stop the
archive command, which has its own connection. The contract (`documentArchiveService.js`,
"Consistency boundary"; one shared mechanism, `createSourceGuard`):

1. **Every change is an event.** Archive, restore, and permanent delete each append a row to
   `document_archive_log` in the same transaction as the change, so the library generation moves
   on all three, in any process.
2. **A watermark first.** A request reads the generation before it reads any evidence, then notes
   every document whose passages it retrieved (whether or not they end up cited).
3. **Retrieval's availability check.** Retrieval's last availability check, just before
   selection, drops any candidate whose document is archived or deleted at that moment. (The
   selection step reads only the documents' content-group keys after it.) That one rule covers the
   query-embedding wait and the gap between the vector-cache read and the keyword read. The freed
   slots are refilled from the remaining candidates. A document *restored* during the embedding
   wait is searched.

   With reranking on, the same check runs **before** the pool is built, so the reranker is never
   shown an unavailable passage. The pool is noted in the request's guard, because the reranker
   orders every passage in it, returned or not. If any pool document changes during the rerank,
   the ranking is rejected with the request, before the answer model is paid for. A document
   restored during a rerank is not added, since that would need another paid rerank.
4. **Publication under the write lock.** The result is published only if no noted document has a
   log event after the watermark and none is archived now. The check runs **inside** one
   `BEGIN IMMEDIATE` transaction together with the hand-off, so no other process can commit
   between them:
   - Ask and suggestions: the response is handed to Express inside it;
   - the planner: readiness, the plan run, the checklist draft, and the `done` frame are all built,
     saved, and sent inside it.

   The hand-off is synchronous and short. **No transaction or lock is ever held across a model
   call or the embedding call.**
5. **Earlier stops.** The same check runs, without the lock:
   - after each model wait (and after a rerank), so nothing is verified that cannot be published;
   - in the planner, also **before each model call**, so a passage changed while a tool ran is not
     sent to the model.

   These only save spending and keep changed passages from being sent. A change committed
   **during** a model call can only be caught after it. The guarantee is point 4.

On a change, the whole result is discarded, because dropping a citation would keep the passage's
influence on the text. The owner sees "A document this answer was based on was archived, restored,
or deleted while the answer was being prepared, so the answer was discarded. Please try again."
Nothing calls a model again on its own.

- Ask and suggestions answer `409` with that message.
- The planner's `error` frame carries `code: "planner_sources_changed"`, `reason: "sources_changed"`.

**The boundary**, exactly: a change committed by any process before the publication transaction
takes the write lock discards the result; a change committed after it commits is after publication
(archiving never recalls an answer already sent). The rule is deliberately conservative: an archive
that was then restored, or a change that happened before the passage reached the model, still
discards.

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
- **Requests in progress:** `createSourceGuard` in `documentArchiveService.js` (above), used by
  `routes/ask.js`, `routes/symptoms.js`, and the planner; retrieval's hand-off filter is
  `withoutUnavailableDocuments` in `chunkRetrievalService.js`.
- **Exact restore:** the digest covers chunk id, page, index, text, embedding bytes, and embedding
  version. It deliberately leaves out the N5 scope columns, which are derived and may be
  re-backfilled while a document is archived.
- **Duplicates:** upload and bulk import share one lookup, `findDocumentByFileMd5` in
  `documentService.js`. It looks at `file_md5` first and, when no active document holds it, at the
  few older documents migration 007 had to leave without one (their identical twin took the
  unique value). Their files are compared by size, then hashed. Nothing is written to those rows.

## Not done here, on purpose

- No Documents-page UI: deferred indefinitely (roadmap N10). The command does the cleanup.
- Backfills keep processing archived chunks:
  - `embed:backfill` re-embeds them after a model change (a few cents), so restore stays instant;
  - `backfill:applicability` tags them.
- Read-only diagnostics (`diagnose:document-health`, `diagnose:zero-chunks`,
  `diagnose:applicability`, `analyze:ocr-quality`) still read every stored document. Their reports
  describe the stored library, not the active one.
- No disk is freed: archived PDFs stay in `UPLOADS_DIR`. Permanent deletion remains `DELETE
  /api/documents/:id`, a separate decision.

## Integration with N5 (applicability)

- **Shared code with PR #210.** Both PRs change `server/src/services/aiAnswerService.js` (the
  shared docs `CLAUDE.md`, `DATA_MODEL.md`, and `docs/api.md` too):
  - #210 adds the scope loader (`withChunkEntryScopes`, `loadChunkEntryScopes`) and an
    applicability profile, passed to `verifyEvidence`;
  - #211 adds the `sourceGuard` option, notes the retrieved passages, and checks the guard after the
    model call, immediately before that same `verifyEvidence` call.

  The hunks are adjacent; the reviewer's read-only comparison found no conflict markers, but the
  merge must keep the guard check before verification and the scope loader on the noted chunks.
  #210 reads stored scope by chunk id for chunks retrieval already returned, so it adds no way for
  an archived chunk to be selected.
- **Integration steps (not blockers for this change on its own), when N5 is rebased onto main:**
  1. list `services/chunkEntryScopeService.js` in **`CHUNK_ID_READERS`**, not `CHUNK_READERS`. The
     guard then checks its query's shape: its one query,
     `SELECT id, scope_at_start, scope_version FROM document_chunks WHERE id IN (…)`, passes (checked
     against #210 at `6c787be`), and a later edit that widened it would fail;
  2. add these tests, **with applicability checking enabled** (the real scope loader and an
     applicability profile set), each archiving from another process as
     `documentArchiveConsistency.test.js` does:
     - a document archived **before** the request: none of its chunk ids reach
       `loadChunkEntryScopes` (assert on the ids an injected `loadEntryScopes` receives);
     - a document archived **during retrieval** (the query-embedding wait, and between the vector
       and keyword reads): none of its chunk ids reach the loader;
     - a document archived, or archived and restored, **during generation**: the answer is
       discarded (`409`, `sources_changed`), whatever the applicability verdicts were;
     - the loader only annotates: the chunks the verifier sees are exactly the chunks the guard
       noted, no more.

  The guard is not loosened for this: `CHUNK_READERS` stays an explicit list, and
  `CHUNK_ID_READERS` is stricter than it.
- **The N5 guards still hold** (`applicabilityNotEnforced.test.js`, `applicabilityScopeNotRead.test.js`).
  The archive reads no scope column; its digest names its columns.
- **Migration numbers:** 009 and 010 are taken by the archive. Anything N5 adds is **011 or later**.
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

### Follow-up review of `fc32b95` (2026-11-30)

A focused Codex follow-up rated findings 3, 4, and 6 resolved and found four remaining problems.
Each was reproduced here by a test that failed first (two of them had been confirmed by the
reviewer from source only).

| Finding | Root cause | Correction | Regression tests |
| --- | --- | --- | --- |
| P1: default hybrid retrieval could return a document archived between the vector-cache read and the keyword read | Two reads, with nothing after them, and another process can commit between any two statements | Retrieval's availability check, the last one before selection, on both the default and the rerank path (replacing the rerank-only filter) | `documentArchiveConsistency.test.js`: an archive between the two reads, through an injectable `loadEmbeddingCache` |
| P1: the final AI check saw only "archived now" (missing an archive then restore, and a delete), and ran before publication | It read current state, not history; deletes left no record; nothing held other writers off between check and hand-off | Deletes are logged (migration 010); `createSourceGuard` checks for any event since the request's watermark, and publishes inside the write lock with the check (planner readiness and draft persistence included) | Same file: archive and restore during generation (Ask, planner), delete during generation, an archive between the service's last check and publication (Ask route, suggestions route), the lock held during the hand-off and during the planner's saves, a stale source archived before the request |
| P2: a request rejected for its reason length could still upgrade a migration-007 database | Only the reason's presence was checked before the database was initialized | One `validateArchiveRequest` for preview and apply, run before any database is opened; and the command no longer upgrades databases at all | `documentArchiveCliSafety.test.js`: an overlong reason on a migration-007 copy (byte-identical) and on an upgraded one, `--apply` refusing a database that is not upgraded, five invalid requests refused by the preview |
| P2: editing migration 009 stranded databases that had applied its original text | A migration was edited instead of added | 009 restored byte-for-byte; migration 010 rebuilds the log (operation ids, delete events), keeping every row and id, keeping operation ids it already has, inventing none | `documentArchiveMigration.test.js`: migration-007, original-009, and revised-009 databases upgraded by a real app start; history identical; old batches restore; an old operation id still undoes; a second start changes nothing |
| N5 documentation claimed no shared code | Both PRs change `aiAnswerService.js` | Corrected above, with the integration tests to add and migration numbering from 011 | (documentation) |

Every new protection was removed on purpose and a test failed each time (17 of 17), and the first
round's CSV, duplicate, Undo, and migration-race protections are still caught.

### Review of `76aabd5` (2026-11-30)

The review confirmed that the concurrency, migration, and publication corrections work, and found
three P2 defects and one data-integrity edge. Each was reproduced by a test that failed first.

| Finding | Root cause | Correction | Regression tests |
| --- | --- | --- | --- |
| P2: an archived passage could still reach the optional reranker, whose ordering then shaped the result | The availability check ran after the rerank, and the pool was not tracked | The check runs before the pool is built; the pool is noted in the request's guard, checked right after the rerank | `documentArchiveConsistency.test.js`: the reranker is never sent a passage archived before it is called; a pool document archived during the rerank (not among those returned) rejects the Ask request with no answer-model call |
| P2: the planner could send one more model request carrying an already-archived passage | The check ran only after each model call | The same guard check also runs before each model call | Same file: a passage archived while a search runs is caught before turn 3 is requested |
| P2: an Undo on a revised-009 database reported a successful no-op; `--log` failed on an original-009 database | The no-op was reported before the schema check; the log read `operation_id` unconditionally | Schema checked before any "done" or "nothing to change"; operation ids on an old layout give the upgrade message; `--log` lists old history without them | `documentArchiveMigration.test.js`: Undo and its dry run on revised-009, an `--apply` no-op on original-009, `--log` and `--log --operation` on original-009, all byte-identical |
| Data integrity (from main, not this PR): a delete that could not get the write lock left the row with its PDF moved aside | A hand-rolled `ROLLBACK` threw "no transaction is active" and skipped the file restore | `deleteDocument` uses the existing `withTransaction` helper | `documentArchive.test.js`: another connection holds the lock; the delete fails, and the row and its PDF stay in place |

Each new protection was removed on purpose and a test failed each time (10 of 10), including the
wiring that passes Ask's and the planner's guard into retrieval.

### Review of `4accb85` (2026-12-01)

The review confirmed the previous four corrections and found two P2 defects, both from source
inspection; each was reproduced here by a test that failed first.

| Finding | Correction | Regression tests |
| --- | --- | --- |
| P2: the planner's tool handler turned a source-change error into an ordinary tool error, so a second search in the same turn still ran (and paid for its rerank), and on the final allowed turn the run ended as "ran out of turns" | The tool handler re-throws `SourcesChangedError` to the existing run-level handler, which fails the run with `sources_changed` at once | `documentArchiveConsistency.test.js`: two searches in one turn (the second never runs); an invalidation on the final allowed turn reports the source change |
| P2: `--log --operation` reported an empty success on a database from before 009, and filtered on a revised-009 database that already had the column but not migration 010 | Operation-filtered logs require migration 010 itself, checked before the "no log yet" return | `documentArchiveMigration.test.js`: `--log --operation` refused on migration-007 and revised-009 databases, plain `--log` still reading both, all byte-identical |

Both protections were removed on purpose and a test failed each time (2 of 2).

Remaining limits:

- A change committed after a result's publication transaction is not recalled (the boundary).
- The rule is conservative: an archive that was restored, or a change before the passage reached
  the model, still discards the request.
- A document restored during a rerank is not added to that search.
- Retrieval called directly, without a request guard (an eval script), filters unavailable
  passages but cannot reject a ranking; every AI feature passes its guard.
- A planner run whose sources changed fails as a whole; the owner starts it again.
- Publication takes the write lock even for a response that used no sources (a refusal, "AI not
  configured"). Skipping it there would save a little contention; deferred as an optimization.
- Publication waits for the write lock like any write (up to the 5-second busy timeout) if another
  process holds it; a longer hold fails that request with an error.
- Re-extracting a document while a request is in progress (`recover:zero-chunks` in another
  process) is not an archive event and is not detected; it is unrelated to archiving.
- Upload and import read the PDFs of documents without a fingerprint whose size matches the upload
  (none, in practice; 7 such documents exist in the owner's library).
- Log rows written before migration 010 have no operation id; their documents are restored by id or
  by batch label.
- The `beforeMigration` option of `initializeDatabase` and the `loadEmbeddingCache` option of
  retrieval exist so tests can reach the race windows deterministically.
