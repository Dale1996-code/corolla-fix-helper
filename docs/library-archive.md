# Library soft archive

Take documents out of the active library without deleting anything, and put them back exactly. This
was built for the vehicle-specific cleanup of the document library (other-plant and other-engine
diagrams, exact duplicates, equipment the car does not have). It is server-side and command-line
only for now; the Documents-page controls come in a separate change.

## What archiving does

| | Archived document |
| --- | --- |
| Ask AI, Repair Planner, procedure suggestions | **Never shown.** Keyword retrieval, the embedding cache, and hybrid retrieval all skip it, so it can never be retrieved, cited, or verified against as evidence |
| Documents list (`GET /api/documents`), keyword search, record pickers, dashboard | Left out (the list shows it with `?archived=only` or `all`) |
| Row, chunks, embeddings, N5 scope columns, tags, summaries | **Unchanged** |
| Stored PDF | **Unchanged**, still in `UPLOADS_DIR` and in every backup |
| Symptom / procedure links, checklist and repair-history provenance | **Unchanged**. They keep pointing at it, and `GET /api/documents/:id` and `/file` still open it |
| Uploading or importing the same bytes again | Refused as a duplicate of the *archived* document (`409` / import skip). It is never reactivated or copied |

Only `documents.archived_at`, `archived_reason`, and `archive_batch` change. Every change is
journalled in `document_archive_log`, with a digest of the document's chunk rows that restore
re-checks.

## The command

`npm run library:archive -- <mode> [--dry-run | --apply] [options]`. `--dry-run` is the default: it
opens the database **read-only** and writes nothing, not even the migration.

```powershell
# What would archiving the Track 1 list do?
npm run library:archive -- --archive --plan "C:\path\track1-incompatible-high.csv" --batch track1-plant --reason "Other plant (Except TMC / NUMMI)"
```

```powershell
# Do it: one transaction, all or nothing.
npm run library:archive -- --archive --apply --plan "C:\path\track1-incompatible-high.csv" --batch track1-plant --reason "Other plant (Except TMC / NUMMI)"
```

```powershell
# Bring back one document, or a whole batch.
npm run library:archive -- --restore --apply --document-id 538
```

```powershell
npm run library:archive -- --restore --apply --batch track1-plant
```

```powershell
# The audit log, for a batch or one document.
npm run library:archive -- --log --batch track1-plant
```

- `--plan` reads the `id` column of a CSV, such as the cleanup track files. It can be repeated and
  combined with `--document-id`.
- `--archive` needs `--reason`.
- A plan naming a document that does not exist changes **nothing**, and the command exits 1.
- A document already in the requested state is skipped, so a run can be repeated safely.
- The restore output says, per batch, whether each document's chunks are byte-identical to when it
  was archived. A difference means the document was re-extracted while archived.

**Before `--apply` on the real library:** run `npm run backup -- "<folder>"`. Archiving is reversible
on its own, but a backup also covers mistakes outside it. Rehearse first on a `VACUUM INTO` copy
by pointing `DATABASE_FILE` at the copy.

## It is safe while the app is running

The server keeps every embedded chunk in memory. That cache is keyed on the **library generation**,
the largest id in `document_archive_log`. Each archive or restore appends a row in the same
transaction as the change, so a running server reloads the cache at its next question and never
serves an archived chunk, even when the change came from the command in another process.

Keyword retrieval reads SQLite directly every time and needs nothing extra.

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
  - a new source file reads `document_chunks` without being listed and justified;
  - a retrieval join drops the predicate.
- **Exact restore:** the digest covers chunk id, page, index, text, embedding bytes, and embedding
  version. It deliberately leaves out the N5 scope columns, which are derived and may be
  re-backfilled while a document is archived.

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
