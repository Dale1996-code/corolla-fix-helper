# API Reference

Every HTTP endpoint the Corolla Fix Helper server exposes, grounded in the route files under `server/src/routes/`. For how these fit together see [architecture.md](architecture.md); for the tables behind them see [DATA_MODEL.md](../DATA_MODEL.md).

## Conventions

- **Base URL:** `http://localhost:4000` (dev frontend on `:5173` proxies `/api` there automatically).
- **No authentication.** Anyone who can reach the server can call everything — see the warning in the [README](../README.md#current-limits).
- **Request gate (no login, but not open to every web page).** `server/src/middleware/requestGuard.js` checks every request before any route runs:
  - **Host allow-list → `421`.** The `Host` header must name this machine: `localhost`, `127.0.0.1` or `[::1]` on any port; with `NETWORK_MODE=1`, also its LAN and Tailscale addresses, its Tailscale MagicDNS name, and any name in `ALLOWED_HOSTS` (see [environment-variables.md](environment-variables.md)). Hostnames are compared, never ports. This is what stops DNS rebinding.
  - **Same-origin writes → `403`.** Every `POST`, `PUT`, `PATCH` and `DELETE` under `/api`, plus `GET /api/settings/backup-export` and `GET /api/symptoms/:id/suggested-procedures`, must come from the app's own pages: `Sec-Fetch-Site` must be `same-origin` or `none` when the browser sends it, otherwise `Origin` must equal the request's own origin (port included). A client that sends neither header is not a browser (curl, scripts, the smoke test) and is allowed: browsers attach `Origin` to every write, so no web page can make such a request.
  - **No CORS.** No origin is ever granted cross-origin access. The client uses relative `/api` URLs, and in dev the Vite proxy makes them same-origin.
- **Requests/responses are JSON** unless noted (uploads are `multipart/form-data`; file/backup routes stream binary; the Repair Planner streams Server-Sent Events). A write that carries a body must send `Content-Type: application/json` (or `multipart/form-data` on the upload routes). A body-less write is fine and reads as `{}`. JSON bodies may be up to **1 MB**.
- **Errors** are always JSON with a single field and an appropriate status code, including errors no route handles itself (malformed JSON, an oversized body, an unknown `/api` path, an unexpected exception):

  ```json
  { "error": "Human-readable message." }
  ```

  `400` invalid input or malformed JSON · `403` cross-site request, or a backup export from anywhere but the host machine · `404` not found, including any `/api` path no route matches · `413` body too large · `415` body not JSON (or, on attachments, not a JPEG/PNG/WebP) · `421` `Host` not on the allow-list · `429` rate limited · `500` server failure, with a generic message (the detail goes to the server console only).
- **Rate limits:** `POST /api/ask`, `POST /api/repair-plan` and `GET /api/symptoms/:id/suggested-procedures` share **one** limiter — one 20-requests-per-minute window per client address, not one window each (in-house limiter, `server/src/middleware/rateLimit.js`; the key is the connecting socket address, since the app does not trust proxy headers, so devices relayed through `tailscale serve` all arrive from the loopback address and share one window). A request the gate refuses never counts against it. Everything else is unlimited, including `POST /api/repair-plan/:runId/safety-acknowledgment`, which makes no model call.
- **PowerShell examples:** plain `GET`/download requests use `curl.exe` (the real curl, not the PowerShell alias). Requests with a **JSON body** use `Invoke-RestMethod` instead. This is deliberate: passing inline JSON to `curl.exe` is mangled by Windows PowerShell 5.1's parser — it strips the double quotes before curl ever sees them (a literal, a `$variable`, and `ConvertTo-Json` output all break the same way), so the server receives invalid JSON and returns `400`. `Invoke-RestMethod` hands its `-Body` to the request in-process, so the JSON survives intact in both Windows PowerShell 5.1 and PowerShell 7. Multipart uploads (`-F`) still use `curl.exe`; if a field value contains spaces, run those from PowerShell 7 or a POSIX shell to avoid the same 5.1 quoting issue.

## Quick Endpoint List

| Method + Path | Purpose |
| --- | --- |
| `GET /api` | API name/version info |
| `GET /api/health` | Health check |
| `GET /api/dashboard` | Summary counts + recent activity |
| `GET /api/documents` | List documents (optional filters, sort, and pagination) |
| `GET /api/documents/filter-options` | Systems, types, and tags in use |
| `GET /api/documents/:id` | One document |
| `POST /api/documents/upload` | Upload one PDF |
| `GET /api/documents/:id/file` | Open the stored PDF |
| `POST /api/documents/:id/extract` | Re-run text extraction |
| `PUT /api/documents/:id` | Edit metadata / favorite / bookmark / tags |
| `POST /api/documents/:id/archive`, `POST /api/documents/:id/restore` | Soft-archive a document out of the active library, or bring it back (nothing deleted) |
| `DELETE /api/documents/:id` | Delete document + full cleanup |
| `GET /api/search` (+ `/documents`, `/symptoms`, `/procedures`, `/notes`) | Keyword search per section — the UI's **Search** sections |
| `POST /api/ask` | **Ask AI** — grounded Q&A over your PDFs (RAG) |
| `POST /api/repair-plan` | Repair Planner agent (SSE stream) |
| `POST /api/repair-plan/:runId/safety-acknowledgment` | Record the owner's safety acknowledgment for one generated plan |
| `POST /api/repair-checklists/from-planner` | Save a completed Repair Planner result as an ordinary checklist |
| `GET/POST /api/symptoms`, `GET/PUT/DELETE /api/symptoms/:id` | Symptom CRUD |
| `PUT /api/symptoms/:id/procedures` | Replace a symptom's linked procedures |
| `GET /api/symptoms/:id/suggested-procedures` | Grounded procedure suggestions |
| `GET/POST /api/procedures`, `GET/PUT/DELETE /api/procedures/:id` | Procedure CRUD |
| `PUT /api/procedures/:id/symptoms` | Replace a procedure's linked symptoms |
| `GET/POST /api/notes`, `PUT/DELETE /api/notes/:id` | Note CRUD |
| `GET/POST /api/repair-checklists`, `GET/PUT/DELETE /api/repair-checklists/:id` | Repair checklist CRUD |
| `POST /api/repair-checklists/:id/items`, `PUT/DELETE .../items/:itemId`, `POST .../items/:itemId/move` | Checklist item add / edit / delete / reorder |
| `GET/POST /api/repair-history`, `GET/PUT/DELETE /api/repair-history/:id` | Repair history CRUD — what work was done, when, at what mileage, and which pages backed it |
| `GET/POST /api/attachments`, `GET /api/attachments/all`, `GET /api/attachments/:id/file`, `DELETE /api/attachments/:id` | Image attachments |
| `GET /api/settings`, `PUT /api/settings/vehicle`, `PUT /api/settings/document-defaults` | Settings |
| `GET /api/settings/backup-export` | Download a `.tar.gz` backup |

---

## Meta

### `GET /api`

```json
{ "name": "Corolla Fix Helper API", "version": "0.1.0" }
```

### `GET /api/health`

```json
{ "status": "ok", "message": "Corolla Fix Helper server is running." }
```

### `GET /api/dashboard`

Returns the vehicle profile, summary counts, and recent lists in one call (all limits are fixed server-side — 5 per list, 8 activity entries):

```json
{
  "vehicle": { "id": 1, "year": 2009, "make": "Toyota", "model": "Corolla", "trim": "LE", "engine": "1.8L" },
  "summary": {
    "totalDocuments": 42, "favoriteDocuments": 3,
    "totalSymptoms": 5, "activeSymptoms": 2,
    "totalProcedures": 7, "totalNotes": 11
  },
  "favoriteDocuments": [ ... ], "recentDocuments": [ ... ],
  "recentSymptoms": [ ... ], "recentProcedures": [ ... ], "recentNotes": [ ... ],
  "activeSymptoms": [ ... ],
  "recentActivity": [ { "key": "document-42", "entityType": "document", "entityId": 42, "typeLabel": "Document", "title": "...", "updatedAt": "..." } ]
}
```

`activeSymptoms` counts statuses `open` and `monitoring`.

---

## Documents

### `GET /api/documents`

With no `limit`, returns **every** document, newest created first. It is kept for API compatibility: no page asks for it any more, because every document link picker (Symptoms, Procedures, Notes) searches `GET /api/search/documents` a page at a time, and the Documents page pages this route.

```json
{ "documents": [ ... ], "total": 42, "matched": 42 }
```

With `?limit=25&offset=0`, pages through instead. `limit` defaults to 50 and is capped at 200; a missing, non-numeric, fractional, or non-positive `limit` falls back to 50, and a bad `offset` to 0. Paging past the end returns an empty `documents` with the counts intact, never an error.

```json
{ "documents": [ ... ], "total": 1443, "matched": 31, "limit": 25, "offset": 0 }
```

`total` is the whole library in the chosen archive view; `matched` is how many documents the filters below leave (equal to `total` with none). Both modes accept the same optional filters and ordering, all applied by the server over the **whole** library before paging:

| Param | Values |
| --- | --- |
| `system`, `documentType` | exact match |
| `tag` | exact match, case-insensitive |
| `favorite`, `bookmarked` | `true` (only those) or `false` (all but those); anything else applies no filter |
| `archived` | omitted (or any other value): the **active** library only. `only`: archived documents only. `all`: both. See [Soft archive](#soft-archive) |
| `sort` | `newest` / `oldest` (by last update, falling back to created) or `title_asc` (the browser's `localeCompare` order with base sensitivity, pinned to `en-US`: case- and accent-insensitive, with symbol- and emoji-led titles before digits and letters; sorted on the server over every matching document before paging); anything else keeps the default order |

Every ordering ends in `id`, so no document appears on two pages or none. A repeated parameter (`?system=a&system=b`) is ignored rather than read as a list. Rows are the same slim list shape as before — no `extractedText`.

### `GET /api/documents/filter-options`

`{ "systems": [...], "documentTypes": [...], "tags": [...] }` — every value in use across the whole library, which is what the Documents page's filter dropdowns offer. The same block that `/api/search/documents` returns as `filters`.

### `GET /api/documents/:id`

`{ "document": { ... } }` in the list's shape, `400` for a non-numeric id, `404` for one that does not exist. An **archived** document is still returned (with `archivedAt` set), so a repair-history or checklist source, an old link, or the PDF itself keeps opening. The Documents page uses it to open a record that is not on the page on screen (a deep link, or a document a filter hides).

### `POST /api/documents/upload`

`multipart/form-data`. PDF only; size capped at `MAX_UPLOAD_SIZE_MB` (default 20 MB).

| Field | Required | Notes |
| --- | --- | --- |
| `pdfFile` | ✅ | the PDF file |
| `system` | ✅ | e.g. `Brakes` |
| `documentType` | ✅ | e.g. `Repair Manual` |
| `title` | – | defaults to a title derived from the filename |
| `subsystem`, `source`, `notes` | – | free text |
| `isBookmarked` | – | `"true"` to bookmark on upload |
| `tags` | – | tag names to apply |

```powershell
curl.exe -X POST http://localhost:4000/api/documents/upload `
  -F "pdfFile=@C:\path\to\brakes-manual.pdf" `
  -F "system=Brakes" -F "documentType=Repair Manual"
```

`201` response:

```json
{ "message": "Uploaded brakes-manual.pdf successfully.", "document": { ... }, "totalDocuments": 43 }
```

Upload also extracts text (with OCR on low-text pages when tools are installed) and rebuilds the document's `document_chunks`. On any failure the stored file and partial rows are cleaned up before the error returns. Common errors: `"Only PDF files are allowed right now."`, `"PDF is too large. The limit is 20 MB."`, `"System and document type are required."`

The same bytes are never stored twice (audit 1B-03). The upload records the file's MD5 in `file_md5`, and a file already in the library, under any filename, is a `409` that names the document holding it. Nothing is written:

```json
{ "error": "This PDF is already uploaded as \"Brake Service Guide\".", "existingDocument": { "id": 42, "title": "Brake Service Guide", "archived": false } }
```

When the bytes belong to an **archived** document, `existingDocument.archived` is `true` and the error says to restore that document instead. The upload never reactivates it and never stores a second copy; `npm run import` skips the same file the same way (`existingDocumentArchived: true` in its report).

Two simultaneous uploads of the same new file store exactly one document; the other gets the same `409`.

The file's **bytes** must be a PDF, not just its name or MIME type: the `%PDF-` header has to appear in its first 1024 bytes (the window pdf.js and Acrobat accept). A file without it is a `400` whose error begins `"This file is not a PDF, even though its name ends in .pdf."`, and nothing is stored (audit 2A-09). The usual cause is a login or error page that a browser saved under a `.pdf` name. The check proves the file type only. A damaged PDF still passes, and its extraction status reports the damage.

### `GET /api/documents/:id/file`

Streams the stored PDF inline. `404` if the document or its file is missing.

- `Content-Type` is always `application/pdf`, whatever `file_type` the row holds (every document is checked to be a PDF on upload and import; a few early rows say `application/octet-stream`, which made browsers download instead of open). `X-Content-Type-Options: nosniff` is set.
- `Content-Disposition` is plain ASCII: `inline; filename="<stored name, ASCII fallback>"; filename*=UTF-8''<original name, RFC 8187>`. In the quoted fallback every character outside printable ASCII, and every `"`, `\` and `%`, becomes `_` (one per character, so `❗️` is two); in `filename*` everything outside the RFC 8187 attr-chars is percent-encoded, including `'`, `(`, `)` and `*`. Browsers show the original name. Before December 2026 a stored name holding any character above U+00FF (an emoji, an em dash) made this route answer `500`, because Node refuses such a header value.
- Upload names are read as UTF-8 (`defParamCharset: "utf8"`), so an uploaded `❗️TSB.pdf` keeps that name instead of a Latin-1 misreading. `GET /api/attachments/:id/file` uses the same header rules, with the image's own type.

### `POST /api/documents/:id/extract`

Re-runs extraction on the stored file and rebuilds its chunks. Returns `{ "message": "Extraction re-run complete.", "document": { ... } }`. Run `npm run embed:backfill` afterwards so new chunks get embeddings.

### `PUT /api/documents/:id`

JSON body; only fields you send are changed, but `title`, `system`, and `documentType` must remain non-empty. `isFavorite` / `isBookmarked` are real booleans here (unlike upload). Sending `tags` replaces the document's tag set.

```powershell
$body = @{ isFavorite = $true; tags = @("torque-specs", "front-end") } | ConvertTo-Json
Invoke-RestMethod -Method Put -Uri http://localhost:4000/api/documents/12 `
  -ContentType "application/json" -Body $body
```

### Soft archive

`POST /api/documents/:id/archive` with `{ "reason": "Except TMC Made diagram" }` (a reason is required; it goes to the audit log), and `POST /api/documents/:id/restore` with `{}`. Both return `{ "change": { "documentId", "status", ... }, "document": { ... } }`, where `status` is `archive` / `already_archived` / `restore` / `not_archived`, and `change.operationId` names the run in the audit log (`null` when nothing changed). `DELETE /api/documents/:id` also writes a `delete` event to that log (migration 010). A repeat is a no-op, not an error. `400` for a bad id or a missing reason, `404` for a document that does not exist. Like every `/api` write, both are refused cross-site (`403`).

An archived document:

- is **never evidence**: keyword retrieval, the embedding cache, and hybrid retrieval skip it, so Ask, the Repair Planner, and procedure suggestions never see it. That holds in a running server even when the change was made by `npm run library:archive` in another process, because the embedding cache is keyed on the library generation;
- **discards a request in progress** that retrieved it. If a document whose passages a request retrieved (cited or not) is archived, restored, or permanently deleted while the request runs, the result is thrown away and no model is called again: `POST /api/ask` and `GET /api/symptoms/:id/suggested-procedures` answer `409` with `{ "error": "A document this answer was based on was archived, restored, or deleted while the answer was being prepared, so the answer was discarded. Please try again." }`, and `POST /api/repair-plan` ends with an `error` frame carrying that message, `code: "planner_sources_changed"`, and `reason: "sources_changed"`, with no readiness, plan run, or checklist draft. The final check and the hand-off of the response happen inside one write transaction, so no change can land between them. See `docs/library-archive.md`, "Requests in progress";
- leaves the active library: `GET /api/documents` (unless `archived=only|all`), `/api/search/documents` and every record picker, and the dashboard;
- keeps everything else exactly: its row, chunks, embeddings, tags, links, provenance rows, and stored PDF. `GET /api/documents/:id` and `/file` still work, and existing symptom, procedure, checklist, and repair-history links keep pointing at it.

Every document payload carries `archivedAt`, `archivedReason`, and `archiveBatch` (all `null` for an active document). Batches and the audit log are managed with `npm run library:archive`; see `docs/library-archive.md`.

### `DELETE /api/documents/:id`

Deletes the document, its stored file, its chunks, its symptom/procedure links, and clears note links:

```json
{ "message": "Document deleted.", "cleanup": { ... } }
```

---

## Search

These back the **Search** sections of the UI ("Search documents", "Search symptoms", "Search procedures", "Search notes"), which sit on the `/search` page below the Ask AI panel. They are plain SQL keyword search: no model call, no `OPENAI_API_KEY`, and unrelated to `POST /api/ask` below.

All search endpoints are `GET`, share the shape `{ "results": [...], "total": n, "filters": {...} }`, and default `sort` to `relevance`. `filters` lists the values currently in use (systems, types, tags...) so the UI can build dropdowns.

| Endpoint | Query params |
| --- | --- |
| `GET /api/search` and `GET /api/search/documents` | `q`, `system`, `documentType`, `favorite`, `bookmarked`, `tag`, `sort`, `limit`, `offset` |
| `GET /api/search/symptoms` | `q`, `system`, `status`, `sort`, optional `limit`, `offset` |
| `GET /api/search/procedures` | `q`, `system`, `difficulty`, `sort`, optional `limit`, `offset` |

`GET /api/search/symptoms` and `GET /api/search/procedures` return every match when no `limit` is sent (the Ask AI page's cards read the whole set). With a `limit` (default 25, at most 100) they return one page plus `limit`, `offset`, and `hasMore`, with `total` still counting every match; that is what the link pickers on the Symptoms, Procedures, Notes, and Repair Checklists pages ask for. A paged symptom search omits `filters`, which only the unpaged Ask AI card uses.
| `GET /api/search/notes` | `q`, `noteType`, `relatedEntityType`, `sort` |

Document search covers metadata, notes, extracted text (including OCR text), and tags.

**Document search is always paged.** It is the one scope that can grow into the thousands, so `/api/search` and `/api/search/documents` add `limit`, `offset`, and `hasMore` to the shared shape and never return the whole library — including when no pagination params are sent. `limit` defaults to 25 and is clamped to a maximum of 100 (a `limit` above 100 is capped down to 100, not rejected); `offset` defaults to 0 and otherwise is used as given, however large, since paging past the end just returns an empty page. Missing, negative, fractional, and non-numeric values fall back to those defaults rather than erroring. `total` is the full count of matching documents (a separate `COUNT(*)` over the same filters), not the number of rows in `results`. Results carry a server-built `snippet`, never the full `extractedText`. The other three scopes are unpaged by default. Procedure search alone also accepts an optional `limit` (default 25, capped at 100) and `offset`, used by the Symptoms page's procedure picker: with `limit` it returns one page of the same ordered results plus `limit`, `offset`, and `hasMore`, and `total` still counts every match; without `limit` its response is exactly as before.

```powershell
curl.exe "http://localhost:4000/api/search/documents?q=caliper&system=Brakes"
curl.exe "http://localhost:4000/api/search/documents?limit=25&offset=50"
```

---

## Ask AI (RAG)

Backs the "Ask a question" panel on the `/search` page — the feature the UI calls **Ask AI**. The route path is unrelated to `/api/search/*` above; only the browser route is shared.

### `POST /api/ask`  *(rate limited: 20/min)*

| Body field | Required | Notes |
| --- | --- | --- |
| `question` | ✅ | max 2000 characters |
| `history` | – | prior conversation turns as `{ role, content }` objects (`role` is `"user"` or `"assistant"`, anything else is treated as `"user"`); used to rewrite vague follow-ups into a standalone question. Only the most recent turns are kept and each `content` is truncated. Turns in any other shape (e.g. `{question, answer}`) are ignored, silently dropping follow-up context |
| `attachmentId` | – | id of one **already-saved** image attachment (Vision Ask) — never raw image data |

```powershell
$body = @{ question = "What is the oil drain plug torque spec?" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/ask `
  -ContentType "application/json" -Body $body
```

Response:

```json
{
  "question": "What is the oil drain plug torque spec?",
  "standaloneQuestion": "What is the oil drain plug torque spec?",
  "status": "answered",
  "answer": "The oil drain plug torque is 37 N·m (27 ft·lbf). [Engine Repair Manual, page 14]",
  "citations": [
    {
      "evidenceId": "ask_ev_v1_0123456789abcdef01234567",
      "documentId": 3,
      "documentTitle": "Engine Repair Manual",
      "originalFilename": "engine-repair.pdf",
      "pageNumber": 14,
      "chunkIndex": 2,
      "snippet": "Install the oil drain plug with a new gasket. Torque: 37 N·m (27 ft·lbf).",
      "evidenceQuote": "Install the oil drain plug with a new gasket. Torque: 37 N·m (27 ft·lbf).",
      "documentAvailable": true
    }
  ],
  "evidence": {
    "documentSupported": [
      {
        "evidenceId": "ask_ev_v1_0123456789abcdef01234567",
        "claim": "The oil drain plug torque is 37 N·m (27 ft·lbf).",
        "evidenceQuote": "Install the oil drain plug with a new gasket. Torque: 37 N·m (27 ft·lbf).",
        "printedFigures": ["37 N·m", "27 ft·lbf"],
        "documentId": 3,
        "documentTitle": "Engine Repair Manual",
        "originalFilename": "engine-repair.pdf",
        "pageNumber": 14,
        "chunkIndex": 2
      }
    ],
    "generalGuidance": [],
    "gaps": []
  }
}
```

`status` values:

- `answered` — every claim verified, with citations (see `evidence` below for what "verified" covers)
- `partial` — at least one claim verified, but something was not: a claim the checks removed, or a fact the model reported the documents do not answer
- `unverified` — legacy compatibility mode produced prose that was not checked claim by claim; `citations` is always empty
- `not_found` — the answer was not established from your documents. This is deliberate refusal, not an error, and it has three causes (below)
- `ai_not_configured` — no `OPENAI_API_KEY` is set. This is decided **before** retrieval, so it says nothing about whether the documents match the question

##### Why a reply is `not_found`

| Cause | `answer` | `retrievedContext` | `evidence` | What it does *not* mean |
| --- | --- | --- | --- | --- |
| **Retrieval found nothing usable.** No chunk came back, or the best chunk is too weak a match, so no answer is attempted | `not in documents` | present only if some weak chunks were retrieved | absent | — |
| **No claim passed verification.** Retrieval found passages, but every claim the model proposed failed the checks listed under `evidence` below, or it proposed none | `not in documents` | present — the passages that were retrieved | present, with `gaps` describing what was removed (figures redacted) | That the PDFs lack the fact. The specification may be on a retrieved page that the model paraphrased, converted to another unit, or cited from the wrong passage. Read `retrievedContext`. With `ASK_DEBUG_METRICS`, a non-empty `metrics.rejected[]` shows claims were rejected rather than never proposed |
| **Defeat refusal.** The question asks to disable, bypass, or defeat a vehicle safety system. A deterministic rule refuses it before any search or model call, with or without an API key | the refusal message, not `not in documents` | absent | absent | That the manuals were searched and are silent on it |

Treat `not_found` as "nothing here is safe to rely on", not as "the documents do not say".

#### `retrievedContext` (not-found and unverified replies only)

A `not_found` reply always returns `citations: []`. When retrieval *did* find
passages that were too weak to answer from, or that the model's claims could not be
verified against, those passages are additionally returned as `retrievedContext` so
a refusal is not a dead end. It is **omitted entirely** when it would be empty:

| Case | `citations` | `retrievedContext` |
| --- | --- | --- |
| `answered` / `partial` | only passages that backed verified claims | absent (the answer already cites its sources) |
| `unverified` | `[]` | present when passages were retrieved; they are not proof of the prose |
| `not_found`, passages retrieved (weak, or every claim failed verification) | `[]` | present, non-empty |
| `not_found`, nothing retrieved, or the defeat refusal | `[]` | absent |
| `ai_not_configured` | `[]` | absent (retrieval never ran) |

Entries use the same shape as `citations`. These passages were **not** used to
answer and are not endorsed as correct — the UI labels them "Retrieved context
(may include passages the answer did not use)".

```json
{
  "question": "What is the water pump torque?",
  "standaloneQuestion": "What is the water pump torque?",
  "status": "not_found",
  "answer": "not in documents",
  "citations": [],
  "retrievedContext": [
    {
      "documentId": 12,
      "documentTitle": "Engine Mechanical Torque Specifications",
      "originalFilename": "engine-torque.pdf",
      "pageNumber": 3,
      "chunkIndex": 0,
      "snippet": "...",
      "documentAvailable": true
    }
  ]
}
```

#### `documentAvailable` (opening the source behind a passage)

Every entry in `citations` and `retrievedContext` carries `documentAvailable`: a
server-side check that the cited document still has a readable PDF in the uploads
directory — the same three conditions `GET /api/documents/:id/file` enforces (the
row exists, it has a usable filename reference, and the file is on disk).

It exists so a client can offer "open the source" **only** when opening it will
work. The Ask UI builds that action from `documentId` and `pageNumber` alone —
`/api/documents/<documentId>/file#page=<pageNumber>` — never from a title,
filename, or any other model-influenced string, and shows a plain "source
unavailable" note instead of a link when `documentAvailable` is `false`. The
document file route is served `Content-Disposition: inline`, so browsers with a
built-in PDF viewer honour the `#page=` fragment; viewers that ignore it still
open the right document, which is why the cited page number stays on screen.

The check fails **closed**: `true` is a positive claim that the server verified
all three conditions, so a lookup that throws reports `false` and logs the
failure server-side rather than advertising availability it never established.
A source can therefore read as unavailable while its file is in fact fine — the
document remains reachable from the Documents page, and the server log names the
document id behind any systematic failure.

#### `evidence` (the default; `ASK_EVIDENCE_CONTRACT=true`)

With the evidence contract enabled, Ask requests atomic claims instead of prose
and applies server-side source, quote, and numeric checks before a claim can
render. The response gains an `evidence` object and `status` may additionally be
`partial`:

| Field | Meaning |
| --- | --- |
| `evidence.documentSupported[]` | Claims that passed the checks below. Each carries `evidenceId`, `claim`, the verbatim `evidenceQuote`, `printedFigures` (see below), `applicability` (see **Vehicle applicability** below), and the source (`documentId`, `documentTitle`, `originalFilename`, `pageNumber`, `chunkIndex`). |
| `evidence.generalGuidance[]` | General mechanical advice explicitly NOT from the documents. Never contains a specification. |
| `evidence.gaps[]` | What the documents do not answer, plus anything removed by verification. |

Server-side verification, in order:

1. The reply must match the JSON schema (hand-written validator). At most 40 claims are checked; if the reply carries more, the rest are dropped, counted, and reported in a gap, so the answer can be `partial` but never `answered`.
2. Each `sourceId` (`S1`..`Sn`, prompt-local; never a database row id) must map to a retrieved chunk.
3. The `evidenceQuote` must be a genuine substring of that chunk (whitespace- and case-insensitive), starting and ending on token boundaries: never inside a word and never inside a number, so `torque 10` is not a quote of `torque 103`.
4. A claim that states no unit-bearing figure must quote at least three words (`quote_too_short`).
5. Every unit-bearing number in the claim must equal a number printed in the quote **in the same unit** (owner decision D1, 2026-10-19). Numbers compare as parsed values, so `12.40 Ω` matches `12.4 Ω` and `1500 rpm` matches `1,500 rpm` (a comma before three digits groups thousands; before one or two it is a decimal mark). Spellings of one unit match each other — `N·m`/`Nm`/`N*m`, `ft-lbs`/`ft.*lbf`/`lb-ft`, `L`/`liters`, `°C`/`deg C`, `V`/`volts` — but nothing converts between units and there is no tolerance: `27 ft-lbf` is not supported by a quote printing only `37 N·m`, `4.7 L` is not supported by `4.2 L`, and `mV`/`V`, `kΩ`/`Ω`, `mA`/`A`, and US/Imperial quarts stay different units (`lmp.`, a lowercase-L spelling of `Imp.` found in one page's text layer, is the Imperial unit). Both ends of a range (`10.5 to 14 V`) are checked, a claim stating either printed end of a range is supported, and a leading minus is part of the value. `kgf/cm2` is a pressure. A quote with no unit-bearing figure at all may support a claim through its bare numbers only when it carries a header unit in the claim's unit (`Torque (N·m): 37`), and then only for the printed number itself. Symbols are case-sensitive, and `A` followed by `/` (`A/C`, `A/F`) is not a current. A current figure in the quote, such as a fuse rating, counts only for a claim stating a current; it never changes how any other unit is checked. Likewise a bare litre symbol in the quote (`2 L`, usually a gear position or a wire colour in these manuals) counts only for a claim stating a volume, and an engine designation (`L4 1.8L 2ZR-FE`, `(2.4L)`) is a name, not a capacity.
6. Every other number in the claim — a figure in a unit the detector does not know, a count, a step number — must itself be printed in the quote (`unrecognized_figure`). Only names are exempt: codes, connectors, and pins (`P0420`, `B9-1`), engine codes (`2ZR-FE`), ordinals, Toyota part numbers, and model years. An unknown unit is compared by its number only, so this is a floor, not a unit check. A number the quote prints **only with a unit** does not count as printed: "the drain plug torque is 37" against a quote printing `37 N·m` is rejected (`unrecognized_figure`, server-side `detail` `unit_missing`; the gap reads "leaves out the unit the cited text prints"), because the claim states no unit and D1 requires the printed value in the same unit. A range, a decimal, and a number printed in two units and never bare are rejected the same way, and so is a figure in a unit the detector does not know. A number the quote also prints bare still passes ("remove the 4 clips" beside "4 mm"), and a bare printing inside a name (`A-1`, `B31-104`) does not count when the quote also prints that value with a unit, so a resistance row's "below 1" is not excused by its pin label. A figure whose unit the quote prints apart from it, in the same sentence, in a column-header shape — in brackets (`Torque (N·m): mounting bolt 37`; not `(A)` or `(L)`, which are step and connector letters as often as units), two or more units side by side (`N*m kgf*cm ft.*lbf`), or alone in the next cell (`Mounting bolt | 37 | N·m`) — counts as printed with that unit, so the unitless claim "the mounting bolt torque is 37" is rejected the same way (`unit_missing`); the claim keeping the unit ("… is 37 N·m") still verifies. The figure's sentence is read in the cited chunk as well as in the quote, so a quote that starts below the header or stops before the unit cell ("Oil drain plug 37" cut from "Torque (N·m): oil drain plug 37, filter cap 25") is rejected the same way; the quote is placed in the chunk as the quote check places it (spacing and case ignored, token boundaries kept), one placement printing no unit for the figure is enough to excuse it, and the chunk can only add rejections — a header unit printed outside the quote never makes a claim verify. A unit word in prose ("at a high rpm", a sentence ending "in") is not a header. A bare number is not read as such a figure when it is a name or step marker, a lone callout in brackets ("(10)"), a multiplier ("x 100 (%)"), a reference right after "terminal", "pin", "step", "connector", "cylinder", "wire", "circuit", "item", "figure", "page", or "cavity", or a count (right before a lowercase plural word, "4 clips", or right after "the", "these", "those", "all", or "both"). A claim that itself prints the figure under the same header unit as its quote ("Strip the lead 8 to 11 (mm)") states the unit and verifies. And when the quote prints a value with a unit, a bare printing of the same number elsewhere excuses the unitless claim only when the nearest content word on one side is the same for both (function words and a short bracketed group like "(15 A)" are skipped; another number is never crossed): "connect terminal 1 to ground" still verifies against "Connect terminal 1 to ground. Voltage: 1 V", and so does a note quoting itself ("… divisible by 5,000"), but "the voltage is 1" no longer does. A loose "°" or "%" is a header only in brackets ("(%)"). **Still accepted:** a bare printing that shares a neighbouring word with the claim by coincidence; a header unit printed in another sentence (only the figure's own sentence is read); a lone header unit with no brackets, run, or cell around it (`Torque N·m drain plug 37`); a one-letter header not in brackets (`Terminal voltage V 11 to 14`); a count written with capitals or two words before its plural ("Remove 4 cover bolts" in a header-unit sentence is read as a figure — the safe direction). A bare table number is printed in its own column's unit and no other (N4-U, reason `numeric_anomaly`): under a header of two or more different units side by side (`N*m kgf*cm ft.*lbf`, or each unit in brackets), a row printing exactly one whole bare number per unit puts its i-th number in the i-th unit, so `37 ft-lbf` or `377 N*m` against `… 37 377 27` is refused; and when the quote stops just before the unit the cited chunk prints after its last number (`… 4.0 41 35` from `… 4.0 41 35 in.*lbf`, or `Turn 90` from `Turn 90°`), that number is printed in that unit. Neither rule can accept anything the verifier refused before. A number under such a header that cannot be placed verifies in **no** header unit (N4-U9, fail closed): a row printing fewer or more numbers than the header has units, two rows with no label between them, a range or tolerance touching the row, or a header of several units printing one of them twice — except that a header repeating each of three or more units side by side the same number of times (`N*m N*m kgf*cm kgf*cm ft.*lbf ft.*lbf`) is read as one column per unit. Likewise, when the chunk prints the quote more than once, a different unit after its last number in any of those places refuses the claim. Correct claims on such rows are refused with the wrong ones; a quote that prints the figure with its own unit is not affected. A number printed before the header, and a header whose units are separated by words or commas, are still judged by the bare-number rule alone. Measured on the 2026-11-16 snapshot (20,447 chunks) against `6c8f4f0`: reading every lone unit as a header newly rejected 262 of 52,056 real self-quoting sentences, mostly counts (a parallel session's first version), so only header shapes count; the shipped rule newly rejects 21 of 52,056 self-quoting sentences and 11 of 87,165 neighbour pairs, every one scanned wiring-diagram text or a probe artefact (the probe splits "sensor No. 2" at "No."), and one "12/2007" date inside a torque table's heading line. Details in `docs/evals/ask-rag-iteration-log.md`. Measured on the 20,447 real chunks: of 13,941 unit-stripped real sentences the old verifier accepted, 13,336 are now rejected and 605 still pass (mostly claims that keep the unit for a range, plus the coincidences above); of 87,165 claim/neighbouring-sentence pairs with a bare number, 83 changed, each a count or step number the quote printed only as a figure.
7. For recognized specification wording, the complete normalized part name from the claim must also occur in the quote (see the boundary below). This rejects an oil-filter-cap claim that cites an oil-drain-plug passage carrying the same torque value.
8. When the quote prints two or more table rows, the claim's figures, part, and conditions must all belong to one row (`row_mismatch`; see **Table rows** below). This rejects the with-filter oil capacity claimed from the without-filter row of a quote holding both. For every quote, one row or many, the conditions a figure holds under must also match between the claim and the sentence printing that figure, and the cited chunk must not leave an unlabelled figure ambiguous (`row_mismatch`; see **Conditions belong to the figure** below). This rejects a wear limit presented as the normal specification. A figure in a table that prints its column header once must also name the column its cell sits under (`row_mismatch`; see **Columns** below), which rejects "the rear height" claimed from a cell printed under Front.
9. A claim that gives figures to **more than one part** must have every one of those parts named in the quote (`subject_mismatch`, server-side `detail` `part_not_in_quote`), and when the quote prints several rows, a row naming that part must print that part's figure (`row_mismatch`, `detail` `part_not_in_row`). This rejects "drain plug to 41 N·m and filter cap to 30 ft-lbf" against a quote printing only the drain plug's `41 N*m (30 ft.*lbf)`. A claim about one part is unaffected, whether it states both units, a range, or two tightening steps. Because step 8 needs one row to print every figure, a claim correctly pairing two parts with two different rows is still rejected: state them as two claims. **Not seen:** a second part with no figure of its own ("…, the same as the filter cap", "… and replace the gasket"), and a stray name set off by a comma alone ("The filter cap, drain plug torque is …"). Conditions are still read over the whole claim, so one part stated twice may drop its "minimum" the second time. **Lost:** "the left and the right caliper bolts" against a page printing "caliper bolt (left and right)", because "right caliper bolt" is not printed as one name.
10. Last, the figure must be printed for the owner's engine or for no engine at all (N5 P3): another engine's figure is rejected as `wrong_variant`, and an ambiguous one — or any engine-scoped figure while no engine code is saved in Settings → Variant details — as `variant_unresolved` (see **Vehicle applicability** below). This rejects "For the 2ZR-FE, the oil drain plug torque is 40 N·m" quoted from a "2AZ-FE engine:" row. It runs after every other check, so it can only remove claims they accepted.
11. The server assigns a deterministic `evidenceId` from the document/page/chunk location and normalized verified quote, and copies that ID to the matching citation. The model cannot choose it.
12. `status` is derived by the server from what actually verified — never taken from the model.

Anything failing a step is removed from the answer and becomes a gap. **Gap text
never reprints the failing value**, so an ungrounded specification cannot render
under any heading. `citations` contains only chunks that backed a claim which
passed these checks, rather than every retrieved chunk.

On this path, each citation also carries the complete verified `evidenceQuote`
and the same `evidenceId` alongside its bounded `snippet` preview. The client
compares the server identifier, source location, and complete quote—not only a
shared preview prefix. Exact duplicate citations collapse; distinct quotes from
the same chunk remain separate because each may support a different atomic claim.

**Current integrity limits:** `ASK_EVIDENCE_CONTRACT` defaults to `true`. The
checks deterministically prove source identity, quote presence, supported
unit-bearing numbers, and lexical subject agreement for common specification
wording (torque, capacity, pressure, clearance, thickness, voltage, resistance,
engine speed, temperature).
They are not a general semantic-entailment engine: unrecognized sentence shapes,
non-numeric claims, pronouns, synonyms, and a long quote that mentions several
parts can still require human judgment. The subject rule intentionally favors a
safe rejection over guessing that two differently worded part names are equal.
Word order is relaxed in exactly three ways, and only within one phrase of the
quote: "X of the Y" also reads as "Y X", the table label "standard" may sit
anywhere, and the words "system" and "installation" may be left out. Every other
word of the part name must still be present, unbroken and in order.

**Table rows.** When the quote prints two or more table rows — runs of values,
each with the label before it — one row must hold every figure the claim states,
name its part (in its own label, or through a shared header over a sub-row that
names no other part), and carry no condition the claim contradicts or omits
where that condition tells the part's rows apart: with/without, front/rear,
left/right, upper/lower, inner/outer, intake/exhaust, hot/cold, new/used,
released/depressed, standard/minimum/maximum/limit, "or more"/"or less", and
designations such as No. 1/No. 2. A claim saying no limit means the standard
value. Otherwise the claim is rejected as `row_mismatch`. A condition printed in
a different sentence from the figure is a different row, so such a claim must be
split; and conditions outside that list are not seen.

**Conditions belong to the figure.** For every quote, including a one-row quote,
the sentence that prints the claim's figure is compared with the claim, using
the same condition list except designations (also `row_mismatch`):

- Every condition the claim states for its figure must be printed in that
  sentence. The same word elsewhere in the quote does not count: "Use a new
  gasket" does not support "the torque for a new drain plug".
- Every condition that sentence prints, other than "standard", must be stated by
  the claim, so a limited figure is never presented as if it always held:
  "Minimum lining thickness: 1.0 mm" does not support "the lining thickness is
  1.0 mm".
- When another row of the **cited chunk**, not only the quote, gives the same
  part a condition the figure's sentence lacks, the unlabelled figure is
  ambiguous and is rejected. Nothing printed makes an unlabelled row the standard
  value; it may as well be the limit.
- A figure under a bare heading ("Torque: 37 N·m") also reads the sentence just
  before it, when that sentence names the claim's part. That sentence can
  support a condition the claim states but never requires one, since its words
  may qualify another noun ("install the drain plug with a new gasket").
- A row listed under a heading — a part name and a colon, then rows labelled
  only by conditions: "Minimum lining thickness: Front 1.0 mm Rear 1.5 mm" —
  holds under the heading's conditions as well as its own, so the Rear row is a
  minimum too: "the minimum lining thickness for the rear" is supported and "the
  lining thickness for the rear" is not. The heading reaches only the rows that
  follow it up to the first row naming a part of its own, and it is only the
  phrase just before its colon, after any earlier colon or spaced dash: in a
  data list, "…fully depressed - Pedal sensor voltage: Min.: … Max.: …", the
  previous item's "depressed" belongs to neither row.
- Only rows that name the claim's part are compared, itself or through such a
  heading: another part's row printing the same figure ("Rotor minimum thickness
  25.0 mm. Pad thickness 25.0 mm") does not support "the rotor thickness is
  25.0 mm".
- "with" counts as a condition only where "without" is printed for the part or
  stated in the claim; otherwise it is ordinary English ("tightened with a
  torque wrench").

These checks are lexical: a listed condition word in the figure's sentence is
taken to qualify the figure even when it modifies another noun, a label printed
only in another chunk is not seen, and conditions outside the list ("at idle")
are not seen. A condition printed after its figure ("0.19 mm (cold)") is read as
the next row's. A heading without a colon, or cut out of the quote, governs
nothing. A claim whose part name the parser cannot read is compared with every
row printing its figure, and one passing row is enough.

**Columns.** A table that prints its column header once ("Front Rear") and then
rows of cells is read by position. When the cited **chunk's** row ends its label
in a header of two or more words from one condition group (front/rear,
left/right, released/depressed, …) and prints exactly one cell per column, each
figure the claim states is placed under the column of its cell. A figure and its
alternate-unit rendering share a cell ("310 mm (12.2 in.)"), and a value with its
tolerance ("1.5° +/- 0.3°") is one cell. The claim must then name that column, and
the quote must still print the column word with the figure (`row_mismatch`):

- naming a different column is `wrong_column`;
- naming none is `column_unstated`, and that holds **even when the quote left the
  header out**, because the table has several columns and the figure could be any
  of them. It holds for every quote the verifier can tie to the table: a quote
  that starts at the row's first cell or carries the row's label (the row is
  singled out and its column attributed), and any quote that cannot be tied to a
  single chunk row but prints a clean column row's cells (it starts at a later
  cell, starts inside a cell, starts at a first cell two rows share, or repeats a
  row the chunk prints twice; labelled or not). Those are read as `possible`: no
  column is attributed, but one must be named. It does not hold for the cases
  listed under *What the column reading does not cover*;
- figures under different columns in one claim are `column_unresolved` — the
  claim is true but cannot be attributed figure by figure, so it must be split.

A row whose cell count does not match its header (a footnoted extra cell, a
stacked table, a part name whose words merely look like a header) is **not read**
and the older rules judge it. A rule rejecting a claim that names a column of
such a header was built and measured on the real corpus: it newly rejected one
legitimate torque specification and protected no row, so it was removed.

The header and the cell count come from the chunk's row, so a quote that begins
inside the header cannot move a cell to another column, and a quote cut after the
first cell has that cell placed under its column.

**A cut quote is still rejected when the row's label carries a condition word the
quote leaves out** (`unlabelled_row`, exactly as before this feature), even when
that word is unrelated to the figure: the vehicle-height table's label sentence
runs back through an unrelated "lower …", so a cut quote of its row is rejected
although the claim is right. Letting a cut quote's own row stop counting as a
sibling would verify it, but it also verified quotes that drop a real "Minimum",
"Reused", "without" or a trailing "or less" (see the iteration log), and no
narrower rule could be shown safe. The verifier prefers to lose the correct claim.
A quote that keeps every cell and the label is not affected.

**What the column reading does not cover.** The verifier is **not** fail-closed
for tables in general, and a verified figure from a table is not column-checked
unless the rules above apply:

- *A header printed only above a table's first row* governs the rows after it,
  but the verifier reads a header only from a row's own label. For those rows a
  claim naming the wrong column is usually rejected (the column word is not in the
  row's sentence) and so is a correct one, but **a claim that names no column is
  accepted**, and a wrong-column claim is accepted when the row's own label prints
  a column word ("Wagon (rear-wheel drive) …"). This is a remaining false accept,
  not a verified safe case; in the saved corpus nearly every column row has such
  rows after it.
- A row printing a single value, a row whose cell count does not match its header,
  a header whose words repeat inside the header ("Front Rear Front axle"), and two
  groups' words side by side give **no reading**: the older rules judge them, and a
  wrong-column claim whose quote prints both header words is still accepted
  there. Two identical rows in one chunk are read as `possible`: a claim naming no
  column is rejected, a wrong-column claim still passes. **The single-value case is
  common, not a corner:** a column row cut by the end of its chunk prints one value
  (an overlapping chunk ends mid-row), so it is not read. In the saved corpus the
  accelerator-pedal header row is printed by 42 chunks in 10 documents, and 21 of
  them end that way: the wrong-column claim is rejected for the other 21 and
  **still accepted for these**, and every one of the 10 documents has at least one
  such chunk.
- *Shapes that are not column headers to the verifier:* a with/without header (the
  word "with" is ordinary English, so that group is never a header); a threshold
  printed after each cell ("1.0 mm or more 1.5 mm or more"), where the "or" joins
  both values into one cell; and an alternate unit printed without parentheses
  ("310 mm 12.2 in."), which is counted as a second cell and placed under the
  second column, so a correct claim for the first column gets `wrong_column`
  while a wrong claim for the second passes. A wrong-column claim can also pass
  on the first two, as it did before this feature.
- *A part name holding both words of a group* ("Rear … x Front …") can read as a
  header. When the row prints exactly as many numbers as there are "columns", the
  row is read as a table and a correct claim naming the part gets `wrong_column`.
  When it prints a different count (the real engine-mount torque row prints three
  numbers) it is not read, and the claim stands. No row of the first kind exists in
  the saved corpus.
- A label-less quote of cells that are not printed inside the column row (a later
  row that relies on the header above it) is tied to nothing, and the older rules
  judge it.

**Correct claims that can now be rejected.** The checks above only add
rejections, so nothing is verified that was not verified before, but some correct,
well-qualified claims are lost. None lets a wrong figure through:

- *A column word anywhere in the figure's clause counts as naming that column,
  negated or not.* With 0.6 to 1.2 V under "Fully Released" (an invented sensor
  table), the claim "The sensor alpha voltage with the pedal **not depressed** is
  0.6 to 1.2 V" names *depressed* and gets `wrong_column`; so does a figure clause
  that mentions the other column in passing ("…and it rises as the pedal is
  depressed"). The same shape was reproduced on a real accelerator-pedal data
  list. Name only the figure's own column.
- *A claim naming no column* against a quote that lands inside a column row is
  rejected by design, including a quote that starts at a later cell, inside a
  cell (at the alternate unit), or at a first cell two rows share.
- *A labelled row the chunk prints twice*, beside a column table whose cell holds
  the same figure, is rejected when the claim names no column (`column_unstated`).
  No instance exists in the saved corpus.
- *An alternate unit printed without parentheses* ("310 mm 12.2 in.") is counted
  as a second cell, so a correct claim for the first column gets `wrong_column`.
- *A part name holding both words of a group* ("Rear … x Front …"), when the row
  prints as many numbers as there are columns, is read as a header and a correct
  claim gets `wrong_column`.

Separately, a cut quote of a row whose label sentence carries an unrelated
condition word stays rejected (`unlabelled_row`); the old verifier rejects it too.
- A header printed only in the previous chunk is not seen.
- A table with several header rows or merged cells is only as reliable as the
  cell count: a coincidental match would place a cell under the wrong column.
  Column order is the order of the extracted text, the same assumption every
  other check makes.

**A figure the manual then compares with its limit (R3).** A figure that has no
qualifier before it (no new/used, maximum/minimum/limit, standard, nominal, specified,
reference, typical, … in its own sentence) and is a single value rather than a range
or a value with a tolerance ("7.0 ± 1.0 mm", "7.0 +/- 1.0 mm") is the limit itself when the
text right after it compares the part with "the maximum", "the minimum" or
"the limit" ("Flange gap 2.4 mm. If the gap is greater than the maximum, replace the
coupler."). A claim that states it plainly ("the flange gap is 2.4 mm") presents the
limit as the normal value and is rejected as `row_mismatch` with the server-side
detail `qualifier_after_figure`. The check runs after every older one and only ever
turns an accept into a reject. It does not depend on how much of the row the quote
copied: the label and the figure, the bare figure, or a figure the chunk prints in
several rows (the claim is refused if any row the quote could be is an unmarked
limit). Before this check a plain claim was refused only by accident, when a
neighbouring row happened to be marked new, used or standard **and** the quote named
the part.

- *What counts as the comparison.* The text that follows the figure, up to the end of
  its sentence. A closing bracket and one full stop or semicolon straight after the
  figure are skipped, so the comparison is usually the next sentence; another figure in
  between means the comparison belongs to that figure. It is read within its first 24
  words, runs of white space counting as one space: a comparing word (greater, larger,
  more, exceeds, above, beyond, over, less, smaller, below, under, shorter, longer,
  higher, lower) followed, within 40 characters and in the same sentence, by the
  maximum, minimum or limit. Words that trail the figure in its own sentence ("at the
  rim", "(see illustration)", "each side") make that sentence, so a comparison after
  them is not seen.
- *It is applied whatever part the comparison names.* An earlier version tied the
  comparison to the figure's own part by word overlap (called A2) and let the claim
  stand when the two looked unrelated. An independent review showed that tie erred in
  both directions, and that its errors went the unsafe way: a plain claim for a limit
  stayed accepted whenever a synonym ("clearance" for the gap), an unusual remedy word
  ("regrind"), or the claim's own words made the two sentences look unrelated. It was
  removed. The cost is the safe direction: a correct claim is refused when the
  comparison really is about another part ("Spacer width 2.0 mm. If the gap is greater
  than the maximum, replace the coupler.").
- *Three layouts are not read as "this figure is the limit".* Each only ever removes a
  refusal, and each is as narrow as the wording allows:
  1. **The comparison prints a limit of its own, in the figure's unit.** Straight after
     the limit word, past connecting words (of, is, at, value, specified, …) and an
     opening bracket, the sentence prints a value in a unit the figure is printed in
     ("greater than the maximum of 2.8 mm" after "2.4 mm", "the limit (2.8 mm)"). That is
     a different limit, so the figure is not it. A printed limit that equals the figure
     in that unit (or spelled "2.40") restates it, and the claim is still refused. A
     number with no unit, or in another unit, is no limit of the figure and excuses
     nothing: "the maximum of 3", "the maximum at 20°C" after a gap or a resistance,
     "the maximum, 2 shims must be removed" (owner decision, 2026-11-26; the first
     version took any number for the comparison's own limit).
  2. **A gauge mark.** A limit word followed by *mark*, *line* or *level* ("lower than
     the minimum line", "above the maximum mark") names a mark on a reservoir or
     dipstick, not a limit of the figure. A longer word ("linear", "marking") is not
     the gauge word.
  3. **A word that declares the ordinary value.** "Specified", "Nominal", "Reference"
     or "Typical" in the figure's own sentence reads like "Standard". Only that
     sentence counts (a word in an earlier sentence, or borrowed from the previous
     sentence to name the part, does not), and only these exact words. The word is
     read from the whole sentence, so a column header that carries it ("Item
     Specified Condition (mm) Flange Gap 2.4") also declares the first row of the
     table ordinary.
- *A negated comparison counts like any other.* "The gap must not exceed the limit",
  "Make sure the gap is not greater than the maximum": the negation says whether the
  part passes, while the only figure next to "the maximum" is still that maximum. A first
  version excused such sentences on the reading that the figure was then within the
  limit; the 2026-11-26 review showed that reading is wrong, and it was removed (owner
  decision). The cost is the safe direction: a correct claim is refused when the negated
  comparison is about another quantity than the figure's ("Torque 37 N·m. Check that the
  runout is not more than the maximum."), as it already was when the comparison is not
  negated.
- *Bare-number table rows* are covered as the older rules cover them: a claim is
  verified only when its quote carries the header unit, and this check applies then.

What it does **not** do, on purpose:

- **It does not make the qualified claim verifiable.** "The maximum flange gap is
  2.4 mm" against the same text is still rejected (`condition_not_in_row`): the word is
  not in the figure's sentence, and trusting a nearby sentence or the previous page's
  heading to qualify a figure was measured, on invented text, to accept wrongly
  qualified claims (34% and 17% of them). In the saved replies to the used-plug question
  five of nine stated the figure with its qualifier and were refused; recovering such
  answers is separate work.
- It does not read a comparison that is not the sentence right after the figure, one
  that starts more than 24 words in or whose limit word is more than 40 characters from
  its comparing word, or one in the next chunk. Nor does it read the previous page's
  heading when no comparison follows the figure: no neighbouring text is passed to the
  verifier.
- It does not read a qualifier printed after the figure in its own sentence ("2.4 mm for a
  used coupler"). No such figure without a qualifier before it exists in the saved library.
- Its reading of "the figure just before a comparison with the maximum is the maximum"
  is the manual's idiom, not a proof. A layout that prints an unlabelled standard value
  and then such a sentence is refused (a correct claim lost, never a wrong figure let
  through); none exists in the saved library.
- *Wordings not read:* "max." / "Max", "exceeded", the plural "limits", "reaches the
  limit", "out of / not within the limit", "… when the maximum is reached", and a
  comparison with the printed number itself rather than a limit word ("If the gap
  exceeds 2.4 mm, replace …").
- *A position or state word exempts the figure.* Any condition word in the figure's own
  sentence counts as a qualifier, so "Front …", "Rear …", "Left …", "Intake …", "Cold …"
  or "Inner …" before an unlabelled limit leaves its plain claim accepted. No row of the
  saved library has this shape (measured 2026-11-26), so the rule is not widened for it.
- *A unit printed in a header elsewhere in the chunk* can turn a bare count inside the
  comparison into a row of its own ("If the gap at 2 points is greater than the
  maximum …" after "Torque (N·m): bolt 5"), and the comparison is then not seen.
- *A word that declares the ordinary value is trusted.* If a real table ever prints a
  limit under a column headed "Specified Condition", narrowing 3 would let a plain claim
  for it stand. That has been checked on invented text only.
- *Correct claims the rule can refuse* (the old verifier accepted them): a comparison
  about another part than the figure's ("Spacer width 2.0 mm. If the gap is greater than
  the maximum, replace the coupler."), including two parts that share a measurement
  ("Hub runout 0.05 mm. If the rotor runout is greater than the maximum …") or a modifier
  word ("Oil pump clearance 0.1 mm. If the oil pressure is lower than the minimum …"); a
  different quantity of the same component ("Disc thickness 25.0 mm. If the runout is
  greater than the maximum …"); a limit printed elsewhere rather than straight after the
  limit word ("… above the limit shown on the sidewall"); and a range spelled with a
  spaced hyphen or with its unit repeated ("1.5 - 1.6 mm", "1.5 mm to 1.6 mm"), which is
  read as separate single figures; and a fill warning after a capacity ("Do not fill
  above the upper limit of the reservoir", "above the maximum fill line"), because the
  gauge-mark narrowing reads only a mark/line/level straight after the limit word. They
  are the cost of a lexical rule that refuses rather than guesses.

"Verified" means a claimed figure is **printed in the cited quote, in the same
unit** — not that it is right for this car. In a multi-row quote it also means
the figure's own row names the part, and in any quote that the claim and the
figure's sentence agree on the listed conditions, but the checks are still
lexical. A model that converts or rounds a correct
figure gets `partial` or `not_found` instead of `answered`; that refusal is
intended. A figure in a unit the detector does not know is checked by its number
alone, and the header-table fallback cannot tell which column a bare number came
from unless the column rules above can read the row.

**Vehicle applicability** (N5 P3, `services/evidenceApplicability.js`). One manual can print
a specification per engine, often in one table. The last check reads which engine the cited
chunk prints the claim's figure for, with the applicability tagger
(`services/applicabilityScope.js`): an article title ("Replacement (2AZ-FE)", or a code opening
an all-capitals title, "2AZ-FE LUBRICATION: OIL FILTER: REPLACEMENT"), a "(for 2AZ-FE)"
block, a "2AZ-FE engine:" row label, an exclusion ("Except 2ZR-FE"), a legend, a column header.
An engine code is a row label only in a label position — followed by a colon, an "engine" word
and a colon, a figure, or a capitalized word; in parentheses; or right after "for", "w/", or an
exclusion word. Named in passing ("use the same tool as the 2ZR-FE") it is a **mention**: it
cannot say which engine the text after it covers, so that stretch reads `unresolved` until the
next label, numbered step, or title — unless it repeats the engine already in force (PR #210
review; before, a mention was read as a row label and handed the next figure to that engine).
It starts from the scope the chunk's first word sat in on its page (stored per chunk by N5 P2)
when that was stored by the current tagger version (`scope-v3`) and every stored value is one
the tagger writes — a known code on its own axis, under a kind that carries a value, with no
extra field; otherwise the chunk is read on its own. The ALLDATA account header ("…Corolla
L4-1.8L (2ZR-FE)") and the vehicle designation "1.8L (2ZR-FE)" are never read as evidence in
the manual's text. In a CLAIM, "1.8L (…)" is skipped only when it names the engine saved in
Settings; any other, or any at all with none saved, is compared like any engine a claim names. The scope is taken at the figure itself — every place the
quote prints it, and in a multi-row quote only in the rows naming the claim's part — and
compared with the engine code saved in Settings → Variant details and with any engine the claim
names. The best placement decides:

| Verdict | When | A claim with a figure | A claim with none |
| --- | --- | --- | --- |
| `applies` | A clear label names the owner's engine for the figure (see **The cautious reading** below) | accepted; `applicability: { "verdict": "applies", "engine": "2ZR-FE", "excludedEngine": null }` | accepted |
| `not_stated` | No engine marker covers it (most of the library), the owner's engine is named only in passing, or the source only rules another engine out ("Except 2AZ-FE") | accepted; `{ "verdict": "not_stated", "engine": null, "excludedEngine": null }`, with `"excludedEngine": "2AZ-FE"` for an exclusion — never reported as applying | accepted |
| `unresolved` | A column header, legend, unreadable code, or passing mention; a block inherited from before the chunk whose title is unknown; no engine code saved; or the claim names an engine the source does not scope the figure to | rejected, `variant_unresolved` | accepted; `{ "verdict": "unresolved", "engine": null, "excludedEngine": null }` — but rejected (`variant_unresolved`, `mixed_quote`) when the quote also prints another engine's text |
| `other_variant` | The source scopes it to another engine, by the tagger's reading or the cautious one, or the claim names a different engine than the source | rejected, `wrong_variant` | rejected, `wrong_variant` |

A claim with no figure is judged over the stretch its quote covers, skipping the label itself (a
quote starting on "<2AZ-FE>" or "(for 2AZ-FE)" is judged by the text under it, so it is the
2AZ-FE's). The response contract checks the three fields together: `engine` is an engine code
only with `applies`, `excludedEngine` only with `not_stated`, and each is `null` otherwise.

**The cautious reading** (owner's rule, 2026-12-26). The tagger's verdict is then tightened by a
second reading of the same labels, which can refuse or downgrade but never accept. Another
engine's title holds until the next title or article; an unnumbered heading ("LUBRICATION SYSTEM
(for 2AZ-FE)", "2AZ-FE ENGINE 1. …", or any name straight before step 1; one followed by a later step number is itself a numbered step), through its numbered steps; any other label or mention, until a numbered step, a
title, or a printed heading closing in "(for 2ZR-FE)". **Text after a figure or
instruction fails closed:** another engine named in the same step, by the end of the next sentence
and before any label for the owner's, refuses it, whatever title or row it is under and whatever
words stand between ("40 N·m Maximum (for 2AZ-FE)", "40 N·m. Only for 2AZ-FE", "40 N·m [2AZ-FE]", or
a footnote "*1: Only for 2AZ-FE" on a figure marked *1). The only exceptions are names that clearly
open the next item: a new numbered or lettered step, a label with a colon, a row label after a full
sentence or in a run of rows that each open with their label, and a title in angle brackets followed
by a heading, or, after a full sentence under another such title, by any capitalized word. A name
inside a bracketed cross-reference counts against the text before it, never the text after. An owner's
engine named in passing ("with the 2ZR-FE tool") is not a label. The
owner's engine counts only when named by a title that reads as one, such a heading, or a row label
after a sentence, cell, or figure — and a row label, or any other "(for 2ZR-FE)", speaks only for
its own sentence. A shortened code ("2AZ:") or an "Others:" row counts against a
claim, never for one. "Not for", "does not apply to", "except",
and the like rule the named engine out. So "2AZ-FE engine: Use the same tool (2ZR-FE). Oil drain
plug 40 N·m" is refused, and the same words with no 2AZ-FE label read `not_stated`. A label at the
very start of a chunk, or an owner row or block stored as the chunk's entry scope, is not a
confirmation, because an "Except" may have been cut off. Cost: a correct owner's figure is refused
when it sits a sentence or more after its row label in another engine's section, and so is an
unmarked figure in the sentence after "… (for 2AZ-FE).", an owner's figure labelled "(for 2ZR-FE)"
after a 2AZ-FE one in the same run, a figure for both engines whose label starts with the 2AZ-FE, an unmarked or owner's figure
followed by a 2AZ-FE's in the same sentence or the next ("40 N·m. Wipe the pan (for 2AZ-FE)"), a
comparison ("same as 2AZ-FE"), a row labelled by plant and engine
("except <plant> Made 2ZR-FE"), and an owner's step labelled "(b) for 2ZR-FE:" after one labelled "(a) for 2AZ-FE:".

The server-side `detail` (not in the response) says which: `other_engine`,
`other_engine_in_force` (the cautious reading), `claim_engine_contradicted`, `scope_unresolved`, `owner_engine_unknown`,
`claim_engine_not_stated`, `mixed_quote`, or `not_placed`. The gap names the other engine ("the manual gives
this for another engine, 2AZ-FE") but never the figure. A value both engines print verifies when
the quote prints it in the owner's block; quoted from the other engine's block alone it is refused
even though the number is the same (the claim must cite the owner's block). Only the engine axis
is checked: build plant, VSC, transmission, and Smart Key are not (N5 P5). `applicability`
says what the page prints, not that a claim is right for the car.

**Not covered:** marker words only, so prose ("models with the larger engine") reads
`not_stated`; a chunk saved before migration 008 and never backfilled, or stored under an older
tagger version, is read on its own and cannot see a block or title that began before it; a block
continued over a page break, "(2.4L)"/"(1.8L)" size labels, and a label for text more than a sentence
before it are missed, so such text is accepted, as before P3: as `not_stated`, or, under a clear title
or heading for the owner's engine, as that title says (`applies`). For `not_stated` the Ask page now says so beside each
such claim ("Engine: the cited text does not say which engine this is for. Check that the page
covers your engine."), as it says "gives this for the 2ZR-FE" beside an `applies` claim and
"not checked" for a missing or inconsistent field. Also not covered: a claim naming an engine
by size ("the 2.4L") is not compared, and two "(for X)" blocks less than 40 characters apart
with no figure between them read as a column header, so a short step inside one is
`unresolved` and kept (a figure there is refused). The Repair Planner and retrieval do not
apply this check (N5 P6, P4). Measured on a copy of the library: of 33,567 self-quoting
specification sentences the verifier already accepted, 243 are newly refused with the engine
code set to 2ZR-FE (136 another engine's figure) and 1,346 with none saved; the review fixes
changed no specification verdict and newly refuse 306 of 36,687 instruction quotes, each
printing another engine's text; see `docs/evals/ask-rag-iteration-log.md`, "N5 P3" and "N5 P3
review remediation".

**`printedFigures`** (owner decision D1). Each verified claim lists, for every
unit-bearing figure it states, the quote's own text for the figure that matched —
verbatim, as the manual prints it, never the claim's spelling. A claimed
`76 ft-lbs` lists `76 ft.*lbf`; a claimed `1500 rpm` lists `1,500 rpm`; a claimed
`12.40 Ω` lists `12.4 Ω`. A figure printed as part of a range lists the whole
printed range, so a claimed `80 °C` from `80 to 84 °C` lists `80 to 84 °C`, and a
claim stating both ends lists that range once. A figure matched through the
header-table fallback lists the bare printed number (`37`), because the page
prints its unit only in the header. Entries are in claim order with duplicates
removed, and every entry is a substring of `evidenceQuote`. The list is empty when
the claim states no specification; numbers checked only by step 6 (counts, step
numbers, unknown units) are not listed. It comes from the same comparison as step
5, so it shows what was compared — like the quote, it does not make the claim
correct. The field is optional in the response contract: a consumer reading an
older response, or one without it, should show no figure rather than guess one.

Setting `ASK_EVIDENCE_CONTRACT=false` is an explicit compatibility escape hatch.
It changes a legacy successful reply to `status: "unverified"`, keeps the prose,
returns `citations: []`, and moves retrieved passages to `retrievedContext`. The
UI shows an amber "not document-backed" warning and never renders those passages
under Sources. This is a response-contract change for consumers that deliberately
disable verification; verified/default responses retain `answered`, `partial`,
or `not_found` and gain the additive `evidenceId` field.

`status` values on this path: `answered` (all claims verified, no gaps),
`partial` (some verified, some gaps), `not_found` (nothing verified).

**Model-call failures.** When the model reply cannot be confirmed as finished —
truncated, filtered, cancelled, still generating, refused, or malformed — the
request fails with a `500` and a short safe `error` string rather than returning
a partial answer. Provider error text is never forwarded to the client.

#### Machine-readable response contract

`server/src/services/askResponseContract.js` describes this success payload:
`ASK_RESPONSE_STATUSES`, `ASK_REJECTION_REASONS`, `ASK_RESPONSE_SCHEMA`, and
`validateAskResponse(payload)`. The route validates every successful response
against it, and `eval:answers` validates each result before scoring, so the two
cannot disagree about the shape.

The route's check is a **tripwire, not a gate**: a mismatch is logged and the
response still goes out, because a shape bug in this server should not become an
outage for a user who asked a valid question. Validation errors are `path:
reason_code` strings carrying no field values, so they are safe to log verbatim.

This validates shape and enum membership only. It is not the evidence-integrity
check — the client separately binds each claim to a citation by `evidenceId` and
exact quote, which is a stronger guarantee than any schema. A payload passing
validation is **not** a statement that its answer is grounded.

When `ASK_DEBUG_METRICS=true`, the response also includes a development-only
`metrics` object. The flag is off by default, so normal responses keep the shape
shown above. The object is log-safe: it contains measurements and numeric
references, never document text, titles, filenames, or citation snippets.

```json
{
  "metrics": {
    "retrievalMs": 12,
    "rewriteMs": 0,
    "answerMs": 842,
    "totalMs": 860,
    "chunkCount": 5,
    "citationCount": 2,
    "contextChars": 1840,
    "approxContextTokens": 460,
    "topSemanticScore": 0.91,
    "retrievalMode": "hybrid",
    "chunkRefs": [
      { "documentId": 3, "pageNumber": 14, "chunkIndex": 2 }
    ],
    "rejectedCount": 1,
    "rejected": [
      {
        "channel": "documentSupported",
        "itemIndex": 0,
        "reason": "numeric_anomaly",
        "sourceId": "S1",
        "unsupportedSpecCount": 1
      }
    ]
  }
}
```

The fields come directly from `buildAskMetrics` in
`server/src/services/aiAnswerService.js`:

- `retrievalMs`, `rewriteMs`, `answerMs`, and `totalMs` are rounded
  milliseconds for retrieval, question rewriting, answer generation, and the
  complete request.
- `chunkCount` and `citationCount` count the retrieved chunks and returned
  citations.
- `contextChars` is the total character count of retrieved chunk text, and
  `approxContextTokens` is `Math.ceil(contextChars / 4)`, a rough token estimate.
- `topSemanticScore` and `retrievalMode` describe the first retrieved chunk, or
  are `null` when there is no such value.

##### `metrics.rejected[]` — what the verifier removed

This reports **verifier activity, not retrieval misses**. An ordinary "the
documents do not cover this" answer retrieves nothing usable and rejects
nothing, so `rejected` is `[]`. An entry appears only when the model proposed a
claim, guidance line, or gap *with* evidence and the server-side checks above
tore it out. Distinguishing the two was previously impossible from outside the
process: both end at `status: "not_found"`.

`rejected` is always an array when metrics are present, including `[]`.
`rejectedCount` is the number of items the verifier rejected, counted before
sanitization — if it disagrees with `rejected.length`, an entry was dropped as
unrecognized and the two enums below have drifted from the verifier.

| Field | Type | Meaning |
| --- | --- | --- |
| `channel` | enum | Which part of the model's reply it came from: `documentSupported`, `generalGuidance`, or `gaps`. |
| `itemIndex` | integer | Its position in that channel of the model's original reply, so a rejection can be lined up against what produced it. |
| `reason` | enum | Which check removed it (below). |
| `sourceId` | string or `null` | The prompt-local `S1`…`Sn` label the claim named. `null` for guidance and gaps, which are not sourced, and `null` for any value that is not a plain S-label. |
| `unsupportedSpecCount` | integer | How many unit-bearing specifications in the item were not supported by its evidence — a count only, never the values. |

`reason` is one of `unknown_source`, `quote_not_in_source`, `quote_too_short`,
`numeric_anomaly`, `unrecognized_figure`, `subject_mismatch`, `row_mismatch`,
`wrong_variant`, `variant_unresolved`, `unsourced_specification`, or
`unsourced_gap_specification`, matching the
verification steps listed earlier. For `unrecognized_figure`,
`unsupportedSpecCount` counts the unreadable figures that were not printed.

**What this deliberately does not contain.** The verifier keeps the rejected
claim text, the specific unsupported values, and the parsed part name for
server-side diagnosis; none of them appear here. Those fields carry document
text and the very specifications verification refused to display, and
`ASK_DEBUG_METRICS` is not a sufficient boundary for them: the app binds to
loopback by default, but `NETWORK_MODE=1` opens it to the LAN or Tailscale, and
these responses may be logged. `sourceId` is shape-checked for the same reason —
it is the one field in the record the model chooses.

To diagnose a specific rejection, reproduce it on the server, where the full
record is available.
- `chunkRefs` contains one reference per retrieved chunk with only its numeric
  `documentId`, `pageNumber`, and `chunkIndex` values (or `null` when a value is
  unavailable).

Attachment-specific errors: `400` bad id, `404` unknown/missing file, `415` not a JPEG/PNG/WebP. A bad attachment fails **before** anything is sent to OpenAI.

---

## Repair Planner

### `POST /api/repair-plan`  *(rate limited: 20/min, streams Server-Sent Events)*

| Body field | Required | Notes |
| --- | --- | --- |
| `brief` | ✅ | free-text repair brief |
| `skillLevel`, `availableTools`, `availableParts`, `constraints` | – | strings feeding the readiness rubric |

```powershell
$body = @{
  brief = "Front brakes squeak when stopping. Replace the pads this weekend."
  skillLevel = "beginner"
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/repair-plan `
  -ContentType "application/json" -Body $body
```

`skillLevel` must be `beginner`, `intermediate`, or `advanced` when present; anything else is a 400.

The response is `text/event-stream`; each frame is `data: <json>\n\n` with a `type` of `status`, `tool_call`, `tool_result`, `trace`, `ai_not_configured`, `error`, or `done`. A `tool_call` frame carries only `name`, the server's `turn` counter, and — where they apply — a validated `taskId` (searches) or a `claimCount` (the finalizer); it never carries the model's arguments, and no other frame echoes them either. The `done` frame carries `status: "completed"`, an `evidenceStatus` of `facts_verified` / `partial` / `not_found`, a `procedureCompleteness` that is always `not_confirmed`, the server-rendered plan in `text`, and the assembled `artifacts` (including `requirements` and `evidence.gaps`). The planner does **not** emit `text_delta`: model prose is discarded and the plan is rendered server-side from claims verified against the cited PDF text.

`evidenceStatus` and `procedureCompleteness` answer different questions. `facts_verified` (called `verified` before roadmap PL-1) means every statement shown passed the evidence checks; one accepted statement per task can earn it. It does not mean the plan holds every step: the server cannot see a step that was left out, so it reports `procedureCompleteness: "not_confirmed"` on every completed run, and `artifacts.readiness.level` never reaches `ready`.

A run that cannot produce a verified plan emits an `error` frame with a `code` (`planner_incomplete` or `planner_invalid_output`), a `reason` (`no_canonical_task`, `turn_limit`, `invalid_final_contract`, `provider_incomplete`, `missing_terminal_event`, `malformed_tool_arguments`), and a fixed safe `message` — and **no** `done` frame and no artifacts. The planner core also runs the safety-system defeat gate itself and refuses with `code: "planner_refused"`, `reason: "defeat_request"`, and the refusal text as `message`, before any model call. Through this route that frame never appears — the route refuses the same request first with a JSON `400` — but a caller that runs the planner directly gets the frame. An OpenAI failure (a non-2xx response, or a failed stream) also arrives as an `error` frame with a fixed `message`; the provider's response body never reaches the client or the logs, and any API key it names — whole or masked — is scrubbed even from the server's internal diagnostic.

`Invoke-RestMethod` waits for the stream to finish and returns the concatenated `data:` frames as text — to watch frames arrive live, run the equivalent `curl.exe -N` from a POSIX shell (Bash/WSL). Full protocol, tool list, and readiness rubric: [repair-planner.md](repair-planner.md).

`artifacts.suggestedDiagnostics` lists the brief's symptom and background sentences that were not planned as repairs (roadmap PL-2), each `{ title, system, difficulty, safetyFlags, safetyCritical }` with no id; it is empty when there are none. They never affect `evidenceStatus`. Its hazard and difficulty count in `readiness` as a task's do, so a hazard needs acknowledging and the plan gets a `planRunId`. When the brief names no repair at all, its symptom sentences are `tasks` instead, each with `suggestedDiagnostic: true`, and readiness is always `not_ready` with a score of 0.

When the finished plan contains safety-critical work, `artifacts` also carries a `planRunId` for the acknowledgment route below. A plan with no safety-critical work has no `planRunId` — there is nothing to acknowledge.

Every completed run — `facts_verified`, `partial`, and `not_found` alike — also carries `artifacts.checklistDraftId` and `artifacts.checklistDraft`, the server-built checklist the run can be saved as (see [`POST /api/repair-checklists/from-planner`](#post-apirepair-checklistsfrom-planner)). `checklistDraft` is a **preview**: the authoritative copy stays on the server, and the save route reads it from there rather than from the request.

```jsonc
"checklistDraft": {
  "title": "Replace the front brake pads (+1 more)",
  "status": "planned",
  "description": "Saved from a Repair Planner run (partly verified; procedure not confirmed).",
  "notes": "Saved from a Repair Planner run. ...",   // verified statements + sources, requirements, safety warnings
  "items": [{ "text": "Replace the front brake pads." }],
  "evidenceStatus": "partial"
}
```

`checklistDraftId` is deliberately **separate** from `planRunId`: the two authorize different things and are minted under different conditions, and a plan with no safety-critical work has no run record but is still saveable.

### `POST /api/repair-plan/:runId/safety-acknowledgment`  *(not rate limited: no model call)*

| Body field | Required | Notes |
| --- | --- | --- |
| `acknowledged` | ✅ | boolean; anything else is a 400 |

Records (`true`) or withdraws (`false`) the owner's acknowledgment of the safety-critical work in one already-generated plan, and returns `{ planRunId, safetyAcknowledged, readiness, checklist }` re-scored by the server.

`runId` comes from `artifacts.planRunId` on that plan's `done` frame. The body carries the boolean and nothing else: the canonical tasks, skill level, verified requirement groups, and evidence status all come from the server's own record of the run, and the safety classifier is re-run over those stored tasks. Extra fields in the body are ignored, so a client cannot downgrade safety-critical work, raise its skill level, claim satisfied requirements, or declare the procedure complete.

Acknowledgments are **not persisted**. Runs are held in memory, bounded and TTL'd, and belong to the plan they were generated for — a regenerated plan mints a new `runId` and starts unacknowledged. An unknown, evicted, or expired `runId` is a 404; build the plan again.

Acknowledging does not assert that the repair is safe, correct, or within the owner's ability. It records only that the warning was shown and confirmed, and it satisfies exactly one readiness requirement (`safety_reviewed`, 20 points). It does not make a plan `ready`. Every hazard warning stays on the plan afterwards.

---

## Symptoms

Allowed values — `confidence`: `low` | `medium` (default) | `high`; `status`: `open` (default) | `monitoring` | `resolved`.

| Endpoint | Notes |
| --- | --- |
| `GET /api/symptoms` | `{ "symptoms": [...], "total": n }` — every symptom; each includes `linkedDocuments` and `linkedProcedures`. With `limit`, one filtered, sorted page (below) |
| `GET /api/symptoms/filter-options` | `{ "systems": [...] }` — every system name the symptoms use, for the Symptoms page's System filter |
| `GET /api/symptoms/:id` | `{ "symptom": {...} }` |
| `POST /api/symptoms` | body: `title` (required), `description`, `system`, `suspectedCauses`, `notes`, `confidence`, `status`, `linkedDocumentIds` (array). `201` → `{ "message", "symptom" }` |
| `PUT /api/symptoms/:id` | same fields; partial update |
| `PUT /api/symptoms/:id/procedures` | body `{ "procedureIds": [1, 2] }` — **replaces** the whole linked set; returns the updated symptom |
| `GET /api/symptoms/:id/suggested-procedures` | ranks existing procedures for this symptom, grounded in retrieved chunks. Response carries `status` (`answered`/`not_found`), `aiConfigured`, and `mode` so the UI can show whether ranking was AI-assisted or the deterministic keyword/system fallback (no key needed). Shares the AI rate-limit window (`429`), and as a side-effect GET it refuses a cross-site request (`403`) |
| `DELETE /api/symptoms/:id` | also removes document/procedure links and the symptom's image attachments, and unlinks any note that pointed at it (the note is kept, now with `relatedEntityType: "none"`) |

**Paged list.** Without `limit`, `GET /api/symptoms` returns every symptom and ignores any filter (the Procedures, Notes, and Repair Checklists pages read it that way). With `limit`, it returns one page, filtered and sorted by the server over **every** symptom:

```json
{ "symptoms": [ ... ], "total": 300, "matched": 31, "limit": 25, "offset": 0,
  "statusCounts": { "open": 100, "monitoring": 100, "resolved": 100 } }
```

| Param | Meaning |
| --- | --- |
| `limit` | page size; defaults to 25, capped at 100; a zero, negative, fractional, or non-numeric value falls back to 25 |
| `offset` | rows to skip; defaults to 0. Past the end, `symptoms` is empty while `matched` still counts the matches |
| `q` | case-insensitive substring of the title, system, suspected causes, or notes (not the description) |
| `status` | `open`, `monitoring`, `resolved`, or `active` (open or monitoring) |
| `system` | exact system name |
| `confidence` | `low`, `medium`, or `high` |
| `sort` | `newest` (default, latest update first), `oldest`, or `title` (A–Z, `localeCompare` order) |

`total` and `statusCounts` describe every symptom, whatever the filters; `matched` is how many the filters leave. A status other than `monitoring` or `resolved` counts as `open`. An unknown `status`, `confidence`, or `sort`, or a repeated parameter, is ignored rather than rejected. Ties in any ordering fall back to latest update, then highest id, so a page boundary never repeats or skips a symptom.

```powershell
$body = @{ title = "Squeak when braking"; system = "Brakes"; status = "open" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/symptoms `
  -ContentType "application/json" -Body $body
```

---

## Procedures

Allowed values — `difficulty`: `beginner` | `intermediate` (default) | `advanced`; `confidence`: `low` | `medium` (default) | `high`.

| Endpoint | Notes |
| --- | --- |
| `GET /api/procedures` | `{ "procedures": [...], "total": n }` — every procedure; each includes `linkedDocuments` and `linkedSymptoms`. With `limit`, one filtered, sorted page (below) |
| `GET /api/procedures/filter-options` | `{ "systems": [...] }` — every system name in use, A–Z, for the page's System filter |
| `GET /api/procedures/:id` | `{ "procedure": {...} }` |
| `POST /api/procedures` | body: `title` (required), `system`, `difficulty`, `confidence`, `toolsNeeded`, `partsNeeded`, `safetyNotes`, `steps`, `notes`, `linkedDocumentIds` (array). `201` → `{ "message", "procedure" }` |
| `PUT /api/procedures/:id` | same fields; partial update |
| `PUT /api/procedures/:id/symptoms` | body `{ "symptomIds": [3] }` — replaces the whole linked set |
| `DELETE /api/procedures/:id` | also removes links and image attachments, and unlinks any note that pointed at it (the note is kept, now with `relatedEntityType: "none"`) |

**Paged list (`GET /api/procedures?limit=…`).** The Procedures page asks for one page at a time. The answer is `{ "procedures": [...], "matched": n, "total": n, "limit", "offset" }`: `total` is every procedure, `matched` how many the filters leave.

| Param | Meaning |
| --- | --- |
| `limit` | page size; defaults to 25, capped at 100 |
| `offset` | rows to skip; defaults to 0. Past the end, `procedures` is empty while `matched` still counts the matches |
| `q` | case-insensitive substring of the title, system, tools, parts, steps, or notes |
| `system` | exact system name |
| `difficulty` | `beginner`, `intermediate`, or `advanced` |
| `confidence` | `low`, `medium`, or `high` |
| `sort` | `newest` (default, latest update first), `oldest`, or `title` (A–Z, `localeCompare` order) |

An unknown `difficulty`, `confidence`, or `sort`, or a repeated parameter, is ignored. Ties keep the base order (latest update, then highest id), so a page boundary never repeats or skips a procedure.

---

## Notes

Allowed values — `noteType`: `general` (default) | `observation` | `repair_log` | `reminder`; `relatedEntityType`: `none` (default) | `document` | `symptom` | `procedure`.

| Endpoint | Notes |
| --- | --- |
| `GET /api/notes` | `{ "notes": [...], "total": n }` — every note; linked records come back expanded as `linkedDocument` / `linkedSymptom` / `linkedProcedure`. With `limit`, one filtered, sorted page (below) |
| `GET /api/notes/filter-options` | `{ "noteTypes": [...] }` — every note type in use, A–Z, for the page's Note type filter |
| `GET /api/notes/:id` | `{ "note": {...} }`, or `404` — how the page opens a note that is not on the page it loaded |
| `POST /api/notes` | body: `title` (required), `content`, `noteType`, `relatedEntityType`, `relatedEntityId`. If `relatedEntityType` is not `none`, `relatedEntityId` is required and must point at an existing record. `201` → `{ "message", "note" }` |
| `PUT /api/notes/:id` | same fields; partial update. A link to a missing record is a `400` only when the edit asks for a **new** link. If the note already pointed at a record that has since been deleted, and the edit keeps that link (or omits it), the dead link is cleared and the edit is saved |
| `DELETE /api/notes/:id` | also removes the note's image attachments |

A note links to **at most one** related record.

**Paged list (`GET /api/notes?limit=…`).** The Notes page asks for one page at a time. The answer is `{ "notes": [...], "matched": n, "total": n, "limit", "offset" }`: `total` is every note, `matched` how many the filters leave. `limit` defaults to 25 and is capped at 100; `offset` defaults to 0 (past the end, `notes` is empty while `matched` still counts the matches). `noteType` is an exact note type; `relatedEntityType` is `none`, `document`, `symptom`, or `procedure` (an unlinked note counts as `none`); `sort` is `newest` (default) or `oldest`. An unknown `relatedEntityType` or `sort`, or a repeated parameter, is ignored.

---

## Repair Checklists

Plan a repair as a list of steps you can check off. Each checklist belongs to the single vehicle and holds ordered items (the individual steps).

Allowed values — `status`: `planned` (default) | `in_progress` | `blocked` | `done`. A move takes `direction`: `up` | `down`.

Every write returns the **whole** checklist — its own fields plus `items`, `itemCount`, `doneItemCount`, `sources`, `sourceCount`, and `repairHistoryId` — so the UI can re-render after any change without a second fetch. Editing, adding, deleting, or moving an item also bumps the parent checklist's `updatedAt`, which is why the list is ordered newest-activity-first.

`sources` is the checklist's **durable planner provenance**: `[{ id, documentId, documentTitle, pageNumber }]`, empty for a checklist created by hand. `documentId` is the live link and becomes `null` once that document is deleted; `documentTitle` and `pageNumber` are snapshots taken when the checklist was saved and always survive. It is written only by `POST /api/repair-checklists/from-planner`, from server-derived planner output — never from a request body.

`repairHistoryId` (**N3.3**) is the id of the repair this checklist was completed into, or `null`. It is the completion state a client cannot derive for itself: **`status: "done"` does not imply it**, because `done` is an organizational state that records nothing, so a client that inferred completion from the status would offer to record a repair that already exists. It is a link and not a copy — the id only — and the relationship is one-to-one, enforced by the partial unique index on `repair_history(checklist_id)`. The list view answers it from one batched query for the vehicle rather than a lookup per checklist.

| Endpoint | Notes |
| --- | --- |
| `GET /api/repair-checklists` | `{ "checklists": [...], "total": n }`, most recently updated first |
| `GET /api/repair-checklists/:id` | `{ "checklist": {...} }` |
| `POST /api/repair-checklists` | body: `title` (required), `status`, `description`, `notes`. `201` → `{ "message", "checklist" }` |
| `PUT /api/repair-checklists/:id` | same fields; partial update |
| `DELETE /api/repair-checklists/:id` | deletes the checklist; its items cascade away |
| `POST /api/repair-checklists/:id/items` | body: `text` (required). Appends an item to the end → `201 { "message", "checklist" }` |
| `PUT /api/repair-checklists/:id/items/:itemId` | body: `text` and/or `isDone` (boolean); partial update |
| `DELETE /api/repair-checklists/:id/items/:itemId` | removes one item |
| `POST /api/repair-checklists/:id/items/:itemId/move` | body `{ "direction": "up" }` — swaps the item with its neighbor. At the top/bottom of the list it is a no-op, not an error. |
| `POST /api/repair-checklists/from-planner` | body: `checklistDraftId` (required). Saves a completed Repair Planner result — see below |
| `POST /api/repair-checklists/:id/complete` | records the checklist as a repair that actually happened → a `repair_history` record. See below |

```powershell
$body = @{ title = "Front brake job"; status = "in_progress" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/repair-checklists `
  -ContentType "application/json" -Body $body
```

### `POST /api/repair-checklists/from-planner`

| Body field | Required | Notes |
| --- | --- | --- |
| `checklistDraftId` | ✅ | from `artifacts.checklistDraftId` on that plan's `done` frame |

| Status | Meaning |
| --- | --- |
| `201` | the checklist was created → `{ "message", "checklist", "created": true }` |
| `200` | this draft had already been saved → the same checklist, `"created": false` |
| `400` | `checklistDraftId` is missing or not a string |
| `404` | the draft is unknown or expired — the message tells the owner to build the plan again |

**Trust boundary.** The body carries a draft id and nothing else of consequence. The title, items, notes, verified statements, source labels, safety warnings, **and the structured `documentId` / `pageNumber` provenance** all come from the server's own draft, built from validated planner output when the run completed. Task text, claims, warnings, evidence, or a `sources` array sent in the body are **ignored** — a request cannot write invented repair text into SQLite wearing the planner's authority, and the browser is never the authority for which document backed a repair.

**What the draft contains:** a `planned` checklist titled from the canonical tasks, one normal item per high-level task, and notes holding the statements the evidence contract accepted (each with its document and page), the verified tool/part requirements, the safety warnings raised for those tasks, and any suggested diagnostic actions with their warnings (in the notes, never as items). A `not_found` run saves only the tasks and the warnings, plus an explicit notice that nothing was verified. Every draft also says the procedure's completeness is not confirmed.

**Structured provenance (N3.2).** Alongside that prose, the save writes one `repair_checklist_documents` row per distinct cited page — `documentId`, a `documentTitle` snapshot, and `pageNumber` — returned as the checklist's `sources`. The human-readable citation text in `notes` is **unchanged and kept**; the rows are its queryable twin, not a replacement. Duplicate citations of one page collapse to a single row (first-seen order). The checklist, its items, and its provenance are written in one transaction: if the provenance insert fails, no checklist is saved at all.

**Not stored as provenance:** planner `sourceId` values (`S1`, `S2`, …), chunk ids, embedding ids, and the plan run id. Source ids are scoped to the run that minted them, chunk rows are rebuilt on re-extraction, and a plan run expires in hours. The durable identity is `documentId` + title snapshot + `pageNumber`.

**What it never contains:** the model's own prose, the run's gaps, the placeholder owner-checklist steps, the handoff drafts, the readiness score or acknowledgment state, or any rejected claim.

**Expiry.** Drafts live in the same bounded, in-memory, six-hour store as plan runs and are **not persisted**. A server restart, a TTL expiry, or enough newer runs retires one; the saved checklist itself is a permanent SQLite record and is unaffected.

**Idempotency.** Saving the same draft twice returns the checklist it already became (`200`) instead of creating a duplicate. If that checklist has since been deleted, the draft is saved again.

The result is an **ordinary** checklist: `planned`, fully editable, with no stored link back to the plan run it came from. Nothing about the saved statements is a check-off repair instruction — they are reference notes. The only durable relationship the save creates is to the **documents** it cited.

### `POST /api/repair-checklists/:id/complete`

Records that the checklist's repair was actually carried out, creating one `repair_history` record from it. The **Record completed repair** form on the Repair Checklists page is what calls it (N3.3).

| Body field | Required | Notes |
| --- | --- | --- |
| `performedOn` | ✅ | `YYYY-MM-DD`, validated as a real calendar date |
| `odometerMiles` | | whole number of miles, or `null`/omitted for "not written down". A JSON number, not a string; `0` is a genuine reading |
| `outcome` | | `fixed` \| `partial` \| `not_fixed` \| `unknown` (default) |
| `summary` | | free text |
| `followUp` | | free text |
| `symptomId` | | optional link; must name a symptom that exists |

| Status | Meaning |
| --- | --- |
| `201` | the repair was recorded → `{ "message", "repairHistory", "checklist", "created": true }` |
| `200` | this checklist was **already** completed → the existing record, `"created": false` |
| `400` | invalid date, odometer, or outcome; or an unknown `symptomId` |
| `404` | no such checklist |

**Only the facts come from the body.** The record's `title` is the checklist's title, and its provenance is copied from the checklist's own `sources`. A `title` or `sources` field in the body is ignored: completion reads the evidence the checklist already owns rather than trusting a claim about it. The body supplies only what nothing on the server can derive — when the work happened, the mileage, how it went.

**Plan-run independence.** Completion never consults the plan run store. The run that produced the evidence has almost certainly expired by then — the store is in-memory and bounded to a few hours — which is exactly why the provenance was made durable at save time. A checklist saved weeks ago, on a server that has since restarted, completes with its full evidence intact.

**Provenance is copied, not referenced.** The history record gets its own `repair_history_documents` rows, snapshotted from the checklist's. Deleting the completed checklist afterwards cascades away the checklist's provenance, sets `repair_history.checklistId` to `null`, and leaves the history record's `checklistTitle` and copied sources whole.

**Deleted documents.** A citation whose document was deleted at any point — before the checklist was saved, between saving and completing, or after — carries through as `documentId: null` with its `documentTitle` and `pageNumber` snapshots intact. The document does not have to still exist for the evidence to survive.

**Exactly once.** One checklist records one repair. A repeated request returns the existing record with `created: false` and `200` rather than creating a second historical repair, and the guarantee behind that is a partial unique index on `repair_history(checklist_id)` — not the read-then-write check above it. The same rule binds `POST /api/repair-history`, which returns `400` if you try to link a checklist that is already recorded.

**`status = "done"` is not completion.** `PUT /api/repair-checklists/:id` with `status: "done"` remains an organizational state and creates no history — it was deliberately not overloaded, because recording a repair needs a date, an odometer reading, and an outcome that a status dropdown has nowhere to ask for. Completing a checklist *does* set it to `done`; the implication runs one way only.

---

## Repair History

The durable record that a repair was actually carried out — the roadmap's **N3** foundation. Since **N3.2** one other thing writes here: [`POST /api/repair-checklists/:id/complete`](#post-apirepair-checklistsidcomplete), which creates a record from a completed checklist and copies that checklist's provenance into it. Both entry points share one set of validators, so a date, odometer reading, or outcome that is valid at one is valid at the other.

Since **N3.3** the app reads this at `/repair-history`. That page is a read surface: it lists and opens records, and the way one gets CREATED is by completing a checklist, which is what carries the evidence. The `POST`, `PUT`, and `DELETE` routes below are still supported and still have no UI.

It answers "what did I do, when, at what mileage, why, and which manual pages backed it?" — and keeps answering after the symptom is renamed, the checklist is edited, or the document is deleted.

Allowed values — `outcome`: `fixed` | `partial` | `not_fixed` | `unknown` (default).

| Endpoint | Notes |
| --- | --- |
| `GET /api/repair-history` | `{ "repairHistory": [...], "total": n }`, ordered by the day the work happened, newest first |
| `GET /api/repair-history/:id` | `{ "repairHistory": {...} }` |
| `POST /api/repair-history` | `201` → `{ "message", "repairHistory" }` |
| `PUT /api/repair-history/:id` | partial update — see the snapshot rules below |
| `DELETE /api/repair-history/:id` | deletes the record; its source rows cascade away |

### Body fields

| Field | Required | Notes |
| --- | --- | --- |
| `title` | ✅ | what the job was |
| `performedOn` | ✅ | the calendar day the work happened, exactly `YYYY-MM-DD` |
| `odometerMiles` | | whole miles as a JSON **number**, or `null`/omitted when not recorded |
| `outcome` | | one of the four values above; blank defaults to `unknown` |
| `summary` | | what actually happened |
| `followUp` | | anything to check later. Free text — not a reminder or a schedule |
| `symptomId` | | an existing symptom, or `null` |
| `checklistId` | | an existing repair checklist, or `null`. **One checklist records one repair**: linking a checklist that another record already claims is a `400`, naming the record that has it |
| `sources` | | `[{ "documentId": 12, "pageNumber": 412 }]` — the pages that backed the work. `pageNumber` may be `null` |

`odometerMiles` must be a real JSON number. A numeric **string** is rejected rather than coerced, unlike the path-parameter ids elsewhere in this API: `Number("")` is `0`, so coercing would turn a blank field into a legitimate-looking reading of zero miles. `null` ("I did not write it down") and `0` (a reading) stay different facts. Mileage is stored as whole miles on the repair record; there is no vehicle-level current odometer.

`performedOn` is validated strictly and is not passed to JavaScript's permissive date parser. `2026-02-30` (not a real day), `08/29/2026` (wrong format), and `2026-8-29` (unpadded) are all `400`. There is no "cannot be in the future" rule.

### Response shape

Each record returns its own fields plus `sources`, `sourceCount`, `symptomTitle`, and `checklistTitle`. Every source carries:

- `documentId` — the **live** link, or `null` once that document has been deleted
- `documentTitle` — the **snapshot**, which always survives
- `pageNumber` — the snapshot of the cited page

The current title of a still-existing document is deliberately not returned. Showing a live title over a historical record is the drift this feature exists to prevent.

### Snapshot rules on `PUT`

This is the one place where "field omitted" and "field explicitly set" mean different things, and the difference is load-bearing:

- Editing `summary`, `outcome`, `followUp`, `odometerMiles`, `performedOn`, or `title` **never** refreshes a snapshot. A symptom renamed after the fact stays recorded under the name it had when the work was done.
- Supplying `symptomId` or `checklistId` re-snapshots that relationship from the newly selected record. Setting it to `null` clears the link **and** its snapshot — that is the owner correcting the record, which is different from the record's symptom having been deleted.
- Supplying `sources` replaces the whole set and snapshots the new documents' titles; `[]` removes them all. Omitting it leaves the existing provenance untouched.

### Validation and integrity

| Status | Meaning |
| --- | --- |
| `400` | any invalid value — bad date, out-of-range or non-integer odometer, unknown outcome, malformed `sources`, or an id naming a symptom/checklist/document that does not exist |
| `404` | no such record |

Unknown link ids are refused, never silently stored. A malformed `sources` payload is a `400` rather than being treated as empty — quietly dropping evidence is the failure this feature exists to prevent. Duplicate `{ documentId, pageNumber }` entries are collapsed deterministically, first-seen order kept, rather than raising an error.

Creates and updates write both tables inside one transaction, so a record can never commit its header without its citations. Validation happens before the transaction opens, so a rejected request performs no write at all.

Deleting a **document** does not delete a repair record or its provenance row: the `documentId` becomes `null` and the snapshot title and page number remain. The same holds for a deleted symptom or checklist — the link clears, the snapshot stays.

```powershell
$body = @{
  title = "Front brake pads and rotors"
  performedOn = "2026-08-14"
  odometerMiles = 142350
  outcome = "fixed"
  sources = @(@{ documentId = 12; pageNumber = 412 })
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/repair-history `
  -ContentType "application/json" -Body $body
```

---

## Attachments (images on symptoms/procedures/notes)

JPEG, PNG, or WebP only. Size capped by `MAX_UPLOAD_SIZE_MB`. Documents stay PDF-only — attachments are a separate image feature and never enter search chunks.

| Endpoint | Notes |
| --- | --- |
| `GET /api/attachments?entityType=symptom&entityId=3` | list one entity's images → `{ "attachments": [...] }` |
| `GET /api/attachments/all` | every saved image, newest first (feeds the Vision Ask picker) |
| `GET /api/attachments/:id/file` | streams the image inline |
| `POST /api/attachments` | multipart: `image` (file), `entityType` (`symptom`\|`procedure`\|`note`), `entityId`, optional `caption`. `201` → `{ "message", "attachment" }` |
| `DELETE /api/attachments/:id` | removes the row and the stored file |

```powershell
curl.exe -X POST http://localhost:4000/api/attachments `
  -F "image=@C:\photos\pad-wear.jpg" -F "entityType=symptom" -F "entityId=3" -F "caption=Inner pad wear"
```

---

## Settings

### `GET /api/settings`

```json
{
  "vehicle": {
    "id": 1, "year": 2009, "make": "Toyota", "model": "Corolla", "trim": "LE", "engine": "1.8L",
    "applicability": { "engineCode": "2ZR-FE", "buildPlant": null, "transmissionCode": null, "hasVsc": null, "hasSmartKey": null }
  },
  "runtime": { "databaseFile": "...", "uploadsDir": "...", "maxUploadSizeMb": 20, "port": 4000, "clientPort": 5173, "pathsEditable": false },
  "documentDefaults": { "commonSystems": [...], "documentTypes": [...] },
  "backupExport": {
    "supported": true,
    "message": "...",
    "cli": {
      "command": "npm run backup -- \"/path/to/backup-folder\"",
      "documentation": "docs/backup-restore.md"
    },
    "lastBackup": {
      "recorded": true,
      "createdAt": "2026-11-08T12:00:00.000Z",
      "source": "cli",
      "destination": "D:\\Backups\\corolla-fix-helper-backup-2026-11-08T12-00-00-000Z.tar.gz",
      "archiveBytes": 52428800,
      "file": "found",
      "verification": "passed",
      "verifiedAt": "2026-11-08T12:00:30.000Z",
      "assurance": "verified",
      "ageDays": 2,
      "stale": false,
      "staleAfterDays": 7
    },
    "restore": {
      "supported": true,
      "method": "cli",
      "command": "npm run restore -- \"/path/to/corolla-fix-helper-backup-....tar.gz\"",
      "documentation": "docs/backup-restore.md"
    }
  },
  "ai": {
    "apiKeyConfigured": true,
    "model": "gpt-5.5-2026-04-23",
    "callsToday": 4,
    "countingBasis": "provider requests",
    "dayBoundary": "local",
    "dailyCallLimit": 500,
    "countPersistsAcrossRestart": false
  }
}
```

`runtime` is the fastest way to check which database/uploads paths the live server is actually using.

`backupExport.lastBackup` is the "Last backup" panel on the Settings page. It is **derived on every request** from `backup-status.json`, a small file kept in the same folder as the database (not in the database, not in the uploads folder, and never inside an archive, so a restore cannot rewind it — see [backup-restore.md](backup-restore.md#last-backup-in-settings)). It describes the single most recent successful backup:

- `recorded: false` means no usable record exists (no file, or one that cannot be read). The payload is then just `{ "recorded": false, "stale": true, "staleAfterDays": 7 }`.
- `source` is `"cli"` (`npm run backup`) or `"settings"` (the Settings download). A Settings download is recorded only once the whole archive has been sent to the browser; a failed or cancelled download never is.
- `destination` is the archive's full path, or `null` when the app cannot know it (every Settings download: the browser chooses where the file goes).
- `file` is what the server sees **now**: `"found"` (a file of the recorded size exists — the contents are not re-read), `"missing"`, `"changed"` (the size differs from when it was recorded), or `"not_checkable"` (no known location).
- `verification` is `"passed"` only when `npm run backup` test-restored the archive (unpacked it into a scratch folder and ran the same validation a restore runs); otherwise `"not_run"`. `verifiedAt` is when, or `null`.
- `assurance` is the one field to branch on: `"verified"` (file found **and** test restore passed), `"created"` (file found, no test restore), or `"unknown"` (file missing or changed, or location unknown). A past pass never keeps a missing file `"verified"`. Nothing here means a backup is "safe".
- `ageDays` is whole days since `createdAt` (never negative); `stale` is `true` when it is **more than** `staleAfterDays` (7) old, and always `true` when nothing is recorded.

`backupExport.cli.command` is the backup command text, served here (like `restore.command`) so the UI cannot drift from the script.

`ai` is the safe status block behind the Settings page's **AI** card. Read it carefully before relying on it:

- `apiKeyConfigured` is `Boolean(OPENAI_API_KEY)` and nothing else. **The key, its length, and any prefix of it are never sent.** Do not infer key status from a failed AI request — use this field.
- `model` is `config.openAiAnswerModel`, the effective model for generated answers (`OPENAI_ANSWER_MODEL` → legacy `OPENAI_MODEL` → the pinned default). Ask's vision path and the reranker may use a different model when `OPENAI_VISION_MODEL` / `OPENAI_RERANK_MODEL` are set; those are not reported here.
- `callsToday` counts **provider requests** — individual OpenAI requests made through `postToOpenAiResponses`, `streamResponsesTurn`, and `createOpenAiEmbeddings`, which is what `AI_DAILY_CALL_LIMIT` enforces. It is **not** a count of user actions: one Ask can send up to four (question embedding, query rewrite, rerank, answer) and one Repair Planner run sends one per agent turn plus up to one embedding per document search. Embedding requests (`/v1/embeddings`) have counted since owner decision D4; when the ceiling refuses one, Ask answers `429` with the daily-limit message. A call refused by the daily ceiling is not counted, because no provider request was made. `countingBasis` states this in the payload.
- `dayBoundary` is `"local"` — the count resets at the host machine's local midnight.
- `countPersistsAcrossRestart` is `false`: the counter lives in server memory, so restarting the server zeroes it. Persisting it was deliberately rejected (see `docs/evals/ask-rag-iteration-log.md`).
- `dailyCallLimit` is `AI_DAILY_CALL_LIMIT`; `0` means the ceiling is disabled. Counting continues either way.

`GET /api/settings` is a status read and never increments `callsToday`.

### `PUT /api/settings/vehicle`

Body: `year` (integer 1900–2100), `make` (required), `model` (required), `trim`, `engine`, and
optionally `applicability` — the vehicle's **variant details** used by N5 to tell which row of a
multi-variant table belongs to this car:

| Field | Accepts | Stored as |
| --- | --- | --- |
| `engineCode` | e.g. `"2ZR-FE"`; case and a missing hyphen are normalized (`"2zr fe"` → `"2ZR-FE"`) | text or `null` |
| `buildPlant` | `"TMC"`, `"NUMMI"`, `"TMMC"` (any case) | text or `null` |
| `transmissionCode` | e.g. `"U341E"`, `"C59"` | text or `null` |
| `hasVsc`, `hasSmartKey` | `true`, `false`, `"yes"`, `"no"` | boolean or `null` |

An empty string, `null`, `"unknown"`, or an absent field means **unknown**, which the app treats as
"cannot be confirmed", never as a match. When the body has an `applicability` key, all five values are
replaced, so a field left out becomes unknown. When it has no `applicability` key, the saved values are
left alone. A refused value is a `400` that writes nothing, with one of these errors:
"Engine code must look like 2ZR-FE (a digit, two letters, a hyphen, letters).",
"Build plant must be TMC, NUMMI, TMMC, or unknown.",
"Transmission code must look like U341E or C59.",
"VSC must be yes, no, or unknown.", "Smart Key must be yes, no, or unknown.", or
"Variant details must be an object.". The response is `{ message, vehicle }`, with `vehicle` in the
`GET` shape above.

### `PUT /api/settings/document-defaults`

Body: `commonSystems`, `documentTypes` — the option lists offered on the upload form.

### `GET /api/settings/backup-export`

Streams `corolla-fix-helper-backup-<timestamp>.tar.gz` (database + entire uploads tree) as a download. When the whole archive has been sent it records a `source: "settings"` entry in the last-backup note (no destination, not verified); a failure to save that note is logged and never affects the download. `500` with `{ "error": "Could not create backup export archive." }` if the archive cannot be started (the reason is logged, never sent) — see the [runbook](runbook.md#backup-export-fails). A failure after the first byte cuts the response off, so the browser reports the download as failed instead of saving a short archive. The archive carries a `manifest.json` listing every file's SHA-256, the same as `npm run backup`. Restore is a CLI operation, not an API call ([backup-restore.md](backup-restore.md)).

Host machine only, even with `NETWORK_MODE=1` (`requireLoopback` in `routes/settings.js`). `403` unless all three hold: the connection comes from this machine, the request carries no proxy forwarding header (`Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP`), and its `Host` is `localhost`, `127.0.0.1` or `[::1]`. The last two refuse a request relayed by a proxy on this machine, such as `tailscale serve` or a Vite dev server started with `--host`. Download backups on the laptop itself, at `http://localhost:4000` (or `:5173` in dev). It is also a side-effect GET, so a cross-site request gets `403` too.

---

## Keeping This Document Honest

This reference was written against the route files on 2026-07-02 and last updated 2026-10-18 (the request gate: Host allow-list, same-origin writes, the JSON body contract and error shapes, and the backup export's proxy refusal). When routes change, update this file in the same PR — the route files in `server/src/routes/` are always the source of truth.
