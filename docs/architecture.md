# Architecture

This document explains how Corolla Fix Helper is put together: what runs where, how data flows through the app, which files matter, and why the design is the way it is. It is written for a beginner — terms are explained the first time they appear.

Related docs: [API reference](api.md) · [Data model](../DATA_MODEL.md) · [Repair Planner internals](repair-planner.md) · [Onboarding guide](onboarding.md)

## The Big Picture

The repo has two main parts plus local storage:

```text
client/   React frontend (what you see in the browser)
server/   Express backend, SQLite database setup, API routes, uploads folder
```

```mermaid
flowchart LR
    B[Browser<br/>React app] -->|"/api/... JSON + SSE"| S[Express server<br/>server/src]
    S --> DB[(SQLite file<br/>server/data/*.db)]
    S --> UP[/Uploads folder<br/>server/uploads/]
    S -.->|"only when OPENAI_API_KEY is set"| OAI[OpenAI API<br/>embeddings + answers]
    S -.->|"only for low-text PDF pages"| OCR[Local OCR tools<br/>pdftoppm + tesseract]
```

The app is **local-first**:

- App records (documents, symptoms, procedures, notes, settings) live in one SQLite database file.
- Uploaded PDFs and attachment images live in a local folder.
- The browser talks to the backend only through `/api/...` routes.

Storage remains local-first, but document Q&A is not fully offline when `OPENAI_API_KEY` is configured: `/api/ask` then depends on OpenAI uptime and network latency for query embeddings and answer generation. Without a key, everything else still works and the AI features degrade to an "AI not configured" state.

## Runtime

The backend requires Node.js `>=24 <25` because it uses Node's **built-in** `node:sqlite` module — no SQLite npm package is installed.

During local development (`npm run dev`):

- frontend dev server: `http://localhost:5173` (Vite, with hot reload)
- backend: `http://localhost:4000`
- Vite proxies every `/api` request from 5173 to 4000 (see `client/vite.config.js`), so the frontend code just calls relative URLs like `/api/documents`.

In a production-style run:

- `npm run build` builds the frontend into `client/dist`
- `npm start` starts the backend, and Express serves the built frontend from `client/dist` at `http://localhost:4000` (see `addFrontendRoutes` in `server/src/app.js`)

## Responsibilities

### Client (`client/`)

React 19 + React Router 7 + Tailwind CSS 4. The pattern is simple and repeated:

- One page component per feature under `client/src/pages/` (Dashboard, Documents, Ask AI, Repair Planner, Symptoms, Procedures, Notes, Repair Checklists, Settings). Routes are wired in `client/src/App.jsx`; the visible label for each is in `client/src/lib/navigation.js`, and `PageHeader` derives the browser tab title from the page's own heading (`lib/pageTitle.js`) so nav label, `<h1>`, and tab title cannot drift apart. Note the "Ask AI" page keeps its historical `/search` route and `SearchPage.jsx` filename — it holds the "Ask a question" panel plus the keyword-search sections, which are separate features sharing one page.
- Shared presentational pieces under `client/src/components/` (e.g. `documents/DocumentsList.jsx`, `search/ResultCards.jsx`).
- `client/src/lib/apiClient.js` is a thin `fetch` wrapper (`requestJson`) plus helpers for attachments and symptom↔procedure links.
- `client/src/lib/urlState.js` holds the query-string helpers described below.
- Tests are co-located next to the code (`*.test.jsx`, Vitest + jsdom + Testing Library).

The client holds no data of its own — every page fetches from the API on load.

#### View state lives in the query string

Filters, pagination, and the selected record are **URL state, not component state**, on Documents, Ask AI's four search cards, Symptoms, Procedures, Notes, and Repair Checklists. Holding them in `useState` meant the browser had no record of them, so Back returned to a default list instead of the one the owner had been reading. `client/src/lib/urlState.js` supplies the readers, writers, and the `useDraftTextParam` hook; the rules it enforces:

- **Defaults are omitted.** `/documents` and `/documents?sort=newest&page=1` are the same view, so only the short form is ever produced.
- **Reading is total.** Any string can arrive in a query string, so every reader falls back to its default rather than throwing. `page=abc` is page 1; a `documentId` that is not a positive integer is no selection at all.
- **Writing is additive.** `applyParamUpdates` carries through every parameter it was not asked about, so one page's controls cannot drop another feature's.
- **Push for navigation, replace for normalization.** Applying a filter, changing page, and picking a record push. Clamping an out-of-range page, canonicalizing an unusable value, clearing a selection that names nothing, opening a just-created record, and the debounced commit of a live-typing search box all replace.
- **Selection is derived, and its absence means the page's default record** (`resolveSelectedRecord`) — which is why an untouched list has a clean URL. A selection parameter naming a record that is not loaded is cleared; one that merely sits behind a filter is kept, so loosening the filter brings it back.

Ask AI's documents card and the Documents page have real server pagination: the URL's `page` parameter is turned back into the `limit`/`offset` the API expects (the Documents page also sends its filters and sort, which the server applies across the whole library), and the URL-derived query string is the sole dependency of the fetch, so one URL change (submit, filter, page button, Back, deep link) is exactly one request. The Symptoms, Procedures, and Notes pages page the same way (N7): each asks the server for one filtered, sorted page and opens a record that is not on it by id, and every link picker (documents, symptoms, procedures) searches `/api/search/*` a page at a time, so no page downloads a whole library. `server/test/payloadBudgets.test.js` holds that line. The Ask panel's question and answers are deliberately **not** URL state — see "Not in the Current App".

### Server (`server/`)

ES modules throughout. The layering rule:

- `server/src/index.js` — starts the app (reads the port, listens).
- `server/src/app.js` — `createApp(options)` builds the Express app: security headers, the request gate (Host allow-list, same-origin writes, JSON body contract; no CORS), JSON parsing, all `/api` routers, the rate limiter on the AI endpoints, the JSON 404 and error handlers, and static serving of `client/dist`.
- `server/src/routes/` — **thin** HTTP handlers: parse/validate input, call a service, shape the JSON response.
- `server/src/services/` — the actual logic (extraction, chunking, retrieval, answering, backup...).
- Routes own HTTP-specific work: parsing and validating requests, choosing status codes, and shaping response/error behavior. Dedicated entity services own entity operations, database writes, and the canonical row shapes returned by those routes.
- `server/src/services/vehicleService.js` owns the single-vehicle lookup (`getVehicle` and `getVehicleId`). Routes and other services use it instead of repeating the "first vehicle row" query, so a future multi-vehicle change has one lookup seam.
- `server/src/services/documentService.js`, `symptomService.js`, `procedureService.js`, and `noteService.js` own the corresponding entity operations and row mapping. `server/src/services/searchService.js` owns keyword search and reuses the exported entity mappers for its result shapes.
- `symptomService.js` exports `mapSymptomCore`, and `procedureService.js` exports `mapProcedureCore`. These shared cores contain the common entity fields and linked-document projection; the full API mappers add their one cross-entity link set. Search must reuse these exports (and `noteService.js`'s `mapNoteRow`) rather than duplicating row mapping.
- `server/src/config.js` — the **only** place environment variables are read. Everything else imports `config`.
- `server/src/initDatabase.js` — creates and migrates the SQLite schema on startup via a `schema_migrations` table (numbered migrations, each applied exactly once, transactional).

### Storage

- SQLite database file: `DATABASE_FILE`, default `server/data/corolla-fix-helper.db`
- Uploaded PDFs: `UPLOADS_DIR`, default `server/uploads/`
- Attachment images: `UPLOADS_DIR/attachments/images/` (inside the uploads tree so backups capture them automatically)
- `document_chunks` table: page-aware text chunks with Float32 embedding BLOBs for document Q&A
- Backup export: one `.tar.gz` containing the database and the whole uploads tree

Table-by-table details: [DATA_MODEL.md](../DATA_MODEL.md).

**Delete cleanup is a hard rule:** deleting a document must remove its `symptom_documents`, `procedure_documents`, and `document_chunks` rows, clear note links, and delete the stored file. Symptom/procedure/note deletes similarly remove their attachment rows and image files (the polymorphic `attachments` table has no `ON DELETE CASCADE`, so services do it explicitly).

## The Dependency-Injection Convention (important for tests)

The repo deliberately avoids heavy dependencies: **there is no OpenAI SDK and no agents framework**. OpenAI calls are raw `fetch` against the Responses/Embeddings APIs, and every external dependency is injectable:

- `createApp({ askQuestion, runRepairPlan, aiRateLimiter })` — the routes accept replacement implementations
- `runRepairPlannerAgent(..., { streamTurn })` — the agent accepts a mock model client
- `loadAttachmentImageFromStorage(id, { getAttachment, readImageFile })` — even file reads are injectable

This is why **all tests run without an API key and make no network calls**. Any new AI-touching code must follow the same pattern: take the external call as an injectable parameter with the real implementation as the default.

## Data Flow 1: PDF Upload and Extraction

```mermaid
flowchart TD
    A[POST /api/documents/upload<br/>multipart pdfFile] --> B[routes/documents.js<br/>validate: PDF only, size cap, system + type required]
    B --> C[Write file to UPLOADS_DIR]
    C --> D[pdfService.js<br/>extract text per page with pdfjs-dist]
    D --> E{Page has fewer than<br/>OCR_MIN_TEXT_CHARACTERS?}
    E -- "yes, and OCR tools installed" --> F[pdftoppm renders page to image<br/>tesseract reads text from it]
    E -- no --> G[Keep extracted text]
    F --> G
    G --> H[INSERT documents row<br/>extracted_text, extraction_status, page_count]
    H --> I[documentChunkService.js<br/>rebuildDocumentChunksFromPages<br/>writes page-aware rows to document_chunks]
    I --> J[Searchable by keyword immediately.<br/>Run npm run embed:backfill to add embeddings.]
```

Key points:

- OCR is **local** (Poppler `pdftoppm` + Tesseract), never OpenAI. If the tools are missing, text PDFs still work; scanned PDFs get an extraction status starting with `ocr_unavailable:`.
- If anything fails mid-upload, the route deletes the written file and the partially-created rows before returning an error.
- Re-running extraction (`POST /api/documents/:id/extract`) runs the same pipeline on the stored file and rebuilds that document's chunks.
- The bulk importer (`server/src/scripts/importFolder.js`, `npm run import`) uses this same storage model. It is resumable: it skips duplicates by MD5 hash only (two byte-distinct files that share a basename both import, with the stored filename disambiguated), keeps going after corrupt files, and reports imported / skipped / failed / `IMAGE-ONLY` counts.

## Data Flow 2: Ask AI (RAG)

RAG means retrieval-augmented generation: the server *retrieves* relevant document text first, then asks an AI model to answer *using only that text*.

```mermaid
sequenceDiagram
    participant B as Browser (Ask AI page)
    participant R as routes/ask.js
    participant AI as aiAnswerService.js
    participant Ret as chunkRetrievalService.js
    participant V as askEvidenceContract.js
    participant O as OpenAI API

    B->>R: POST /api/ask { question, history, attachmentId? }
    opt question asks to defeat a safety system
        R-->>B: status "not_found" with a refusal message (no search, no model call)
    end
    R->>AI: askQuestion(question, { history, image })
    Note over AI: the same defeat gate runs again in the core
    opt no OPENAI_API_KEY
        AI-->>B: status "ai_not_configured" (before any retrieval)
    end
    opt follow-up question with history
        AI->>O: rewrite it as a standalone question
    end
    AI->>Ret: retrieve relevant chunks
    Ret->>O: embed the question (once)
    Ret->>Ret: cosine-scan in-memory embedding cache
    Ret->>Ret: fuse embedding ranking with keyword ranking
    Ret-->>AI: top chunks + scores
    alt nothing retrieved, or the best chunk is too weak
        AI-->>B: status "not_found" ("not in documents")
    else usable chunks
        AI->>O: Responses API call with question + passages labelled S1, S2, ...
        O-->>AI: atomic claims, each with a source id and a verbatim quote
        AI->>V: verifyEvidence(claims, chunks)
        V-->>AI: accepted claims + rejected claims (turned into gaps)
        alt no claim accepted
            AI-->>B: status "not_found" + retrievedContext (what was retrieved, not cited)
        else some claim rejected, or the model reported a gap
            AI-->>B: status "partial" + verified claims + gaps + citations
        else every claim accepted
            AI-->>B: status "answered" + verified claims + citations (doc + page)
        end
    end
```

The pipeline, file by file:

1. `server/src/services/documentChunkService.js` — writes page-aware chunks into `document_chunks` at upload/extraction time.
2. `npm run embed:backfill` (`server/src/scripts/embedBackfill.js` → `chunkEmbeddingService.js`) — stores OpenAI embeddings on chunks that don't already have the active embedding version. Versions are stored as `model@dimensions` (e.g. `text-embedding-3-small@512`); a chunk whose version doesn't match the current config is dropped from **semantic** ranking only and still ranks by keyword, so changing the model never mixes incompatible vectors and never makes a document vanish from Ask — but semantic ranking for it needs a re-backfill.
3. `server/src/services/chunkRetrievalService.js` — embeds the question once, cosine-scans an **in-memory cache** of chunk embeddings, and fuses that ranking with keyword ranking (hybrid retrieval). There is no vector database and no SQLite vector extension.
4. `server/src/services/aiAnswerService.js` — runs the defeat gate and the no-key exit, then retrieval and the relevance gate, builds the prompt, calls the OpenAI Responses API with raw `fetch`, and derives the final status.
5. `server/src/services/askEvidenceContract.js` — the verifier. With `ASK_EVIDENCE_CONTRACT` on (the default) the model returns atomic claims, and the server accepts only those whose quote is really in the passage they name and whose numbers match (see [What *verified* means](#what-verified-means)). The status (`answered`, `partial`, `not_found`) is derived from what verified, never taken from the model. Only passages that backed an accepted claim become citations.
6. `server/src/routes/ask.js` — exposes `POST /api/ask` (question capped at 2000 characters; shares the AI rate limit described under Known Risks). It also runs the defeat gate before it loads an attached image.

The refusal path is a feature, not an error: when the documents don't support an answer, the response is `not_found` instead of a guess. It has three different causes, and the response tells them apart:

1. **Retrieval found nothing usable.** No chunks came back, or the best one is too weak a match (`aiAnswerService.js`, before any model call that writes an answer). `answer` is `not in documents`. If some chunks were retrieved but judged too weak they come back as `retrievedContext`; if none were, there is nothing to show.
2. **No claim passed verification.** Retrieval found passages, but every claim the model wrote failed the checks in `askEvidenceContract.js`, or it wrote none. `answer` is `not in documents` — which here does **not** mean the PDFs lack the fact. The specification may well be on the retrieved page and the model may have paraphrased, converted a unit, or cited the wrong passage. The response carries `retrievedContext` (the passages retrieved) and `evidence.gaps` (what was removed, with figures redacted) so the owner can read the page. With the dev metrics flag, a non-empty `metrics.rejected[]` shows claims were rejected rather than never proposed.
3. **The defeat refusal.** A request to disable, bypass, or defeat a vehicle safety system is refused by a deterministic rule before any search or model call, with or without a key. The status is `not_found` but `answer` is the refusal message, not `not in documents`, and there is no `retrievedContext`.

`npm run eval:answers` tests the refusal behavior ([quality-testing.md](quality-testing.md)); the response fields are in [api.md](api.md#post-apiask--rate-limited-20min).

### Optional LLM reranker (off by default)

`server/src/services/chunkRerankService.js` adds an optional second pass over the fused results. It is off by default (`RERANK_ENABLED=false`). When enabled, retrieval over-fetches a wider pool (`RERANK_CANDIDATE_LIMIT`, default 20), asks the model **only** to reorder chunk numbers (never to generate answer content), validates the reply defensively, and slices to the requested limit. Every failure mode — disabled, no key, malformed reply, network error — falls back to the original fusion order, so Ask never fails because reranking failed. `npm run eval:rerank` A/B-compares fusion-only vs reranked retrieval.

### Optional image in Ask (Vision Ask)

`POST /api/ask` accepts an optional `attachmentId` pointing at one **already-saved** image attachment (a symptom/procedure/note photo). The client never uploads a new file here and never sends raw image data; the backend loads the stored file (`loadAttachmentImageFromStorage` in `routes/ask.js`, injectable for tests) and turns it into a `data:` URI. When an image is present, `aiAnswerService.js` switches that one request to structured input (`input_text` + `input_image`) using `OPENAI_VISION_MODEL` (defaults to the answer model). Retrieval still runs on the text question only; images never enter `document_chunks`; every repair spec must still come from cited PDF chunks.

### Suggested procedures for a symptom

`GET /api/symptoms/:id/suggested-procedures` reuses the same retriever (keyword mode, so no key required) to suggest **existing** stored procedures for a symptom. `server/src/services/procedureSuggestionService.js` has two modes behind one injectable seam:

1. **Deterministic fallback** (always available): ranks candidates by keyword/system overlap; needs no key.
2. **LLM-assisted** (key configured): the model ranks the fixed candidate list; any ungrounded or unknown-id suggestion is dropped, falling back to the deterministic ranking.

The model can never create a procedure here — only rank existing ones. Manual link reads/writes live in `symptomProcedureService.js`.

## Data Flow 3: Repair Planner (streaming agent)

The Repair Planner is a hand-rolled tool-calling agent loop — the agent-shaped sibling of Ask. Where Ask answers one question, the planner runs a multi-step loop and assembles structured artifacts.

```mermaid
sequenceDiagram
    participant B as Browser (RepairPlannerPage.jsx)
    participant R as routes/repairPlan.js (SSE)
    participant A as repairPlannerAgent.js
    participant T as repairTools.js (deterministic tools)
    participant O as OpenAI Responses API (streaming)

    B->>R: POST /api/repair-plan { brief, skillLevel, ... }
    R->>A: runAgent(input, { emit, signal })
    loop bounded by maxTurns
        A->>O: streamTurn (model decides which tool to call, ending with finalize_repair_plan; any prose it writes is discarded)
        O-->>A: tool call request
        A-->>B: data: {type:"tool_call"} frame (name and turn, never the arguments)
        A->>T: execute tool (extract_repair_tasks, search_repair_docs, ...)
        T-->>A: deterministic result
        A-->>B: data: {type:"tool_result"} frame
    end
    A->>A: verify the finalizer's claims (repairPlanEvidenceContract.js) and render the plan text from the accepted ones
    A-->>B: data: {type:"done", text, evidenceStatus, artifacts} frame
```

Files: `server/src/services/agent/repairPlannerAgent.js` (the loop), `repairTools.js` (five deterministic tools + JSON schemas), `openAiResponsesClient.js` (the only key-dependent piece), `tracing.js` (span observability), and `repairPlanEvidenceContract.js` (verifies the finalizer's claims). Events stream to the browser as `data: <json>\n\n` Server-Sent-Events frames; no `text_delta` frame is emitted, because the narrative is not streamed — it arrives once, in `done.text`. The full event protocol, readiness rubric, disconnect handling, and how to add a tool are documented in [repair-planner.md](repair-planner.md).

## What *verified* means

Ask and the Repair Planner both render a statement as document-backed only after server-side checks (`askEvidenceContract.js`, `agent/repairPlanEvidenceContract.js`). What those checks establish, and what they leave to the owner:

**Established.** The quote is a verbatim substring of the passage the claim cites, which is a chunk of text extracted from an uploaded PDF. Every unit-bearing number in the claim is printed in that quote in the same unit (no conversion, no tolerance). For common specification wording, the part name in the claim also appears in the quote. The planner adds placement checks (no negator dropped, no cut through a range, a whole clause for specifications and safety instructions) and a task-subject check. Status is derived from what passed, never from the model's own report.

**Not established.**

- **That the PDF is correct.** A forum printout, a manual for another year, or a bad OCR read verifies exactly like a factory service manual. Nothing in the app records or checks a document's provenance.
- **That the PDF applies to this car.** Since N5 P3, Ask's verifier refuses a figure the cited text prints for another engine than the one saved in Settings → Variant details (`wrong_variant`), and one it cannot place (`variant_unresolved`, which includes every engine-scoped figure while no engine code is saved); it reads `services/applicabilityScope.js` through `services/evidenceApplicability.js`, seeded with each chunk's stored entry scope (`document_chunks.scope_at_start`, N5 P2, loaded by `chunkEntryScopeService.js`). A figure the text names no engine for is still accepted, reported as `not_stated`, and the Ask page says so beside the claim ("Engine: the cited text does not say which engine this is for"). Retrieval and the Repair Planner do not apply the check (`applicabilityNotEnforced.test.js` and `applicabilityScopeNotRead.test.js` fail if one starts to), so a planner citation for another engine can still verify (N5 P6). The check reads marker words, not meaning; its limits are in `docs/api.md`, "Vehicle applicability".
- **That the claim follows from its quote.** Non-numeric claims, pronouns, synonyms, unusual sentence shapes, and a long quote naming several parts can verify and still be wrong in meaning.

**What the owner sees.** Each verified Ask claim is shown with its quote, the figure the manual prints, the document's title (its filename when it has no title) and the page, with a link that opens the PDF at that page. Model-written text reaches the browser only in labelled channels — general guidance marked "not from your documents", and gaps with figures redacted.

**Who can use the app at all.** There is no login; the request gate in `middleware/requestGuard.js` stands in for one against *web pages*: a request must name a Host this machine answers to (`421`, which stops DNS rebinding), and a write sent by a browser must come from the app's own pages (`403`). It does not stop a *device*: with `NETWORK_MODE=1`, every device that can reach the port on the LAN or tailnet can read and change everything and spend the OpenAI budget. With the default `NETWORK_MODE=0` the server binds to `127.0.0.1` and only this computer can reach it.

## Key Modules Reference

| File | Role |
| --- | --- |
| `server/src/app.js` | Builds the Express app; DI seams for tests; serves `client/dist` |
| `server/src/config.js` | Reads every env var; computes `openAiEmbeddingVersion` |
| `server/src/initDatabase.js` | Schema creation + numbered migrations (`schema_migrations`) |
| `server/src/database.js` | The shared `node:sqlite` connection |
| `server/src/middleware/rateLimit.js` | In-house fixed-window rate limiter: one instance, 20/min per client address, shared by the three AI routes |
| `server/src/middleware/requestGuard.js` | The no-login request gate: Host allow-list (421), same-origin writes and side-effect GETs (403), JSON body contract (415, `{}` default, 1 MB limit), JSON 404 and error handler |
| `server/src/services/pdfService.js` | PDF text extraction (`pdfjs-dist`) + local OCR orchestration |
| `server/src/services/documentService.js` | Document listing, search, delete cleanup, stored-file resolution |
| `server/src/services/documentChunkService.js` | Rebuilds page-aware `document_chunks` |
| `server/src/services/chunkEmbeddingService.js` | OpenAI Embeddings API calls; versioned BLOB storage |
| `server/src/services/chunkRetrievalService.js` | Hybrid keyword + embedding retrieval; in-memory cosine cache |
| `server/src/services/chunkRerankService.js` | Optional LLM reranker (off by default, fail-safe) |
| `server/src/services/aiAnswerService.js` | Ask orchestration: defeat gate, no-key exit, retrieval gates, OpenAI answer call (+ Vision Ask), status derivation |
| `server/src/services/askEvidenceContract.js` | Ask's verifier: claim schema, quote and number checks, derived status, citations from accepted claims |
| `server/src/services/vehicleService.js` | Single-vehicle `getVehicle` / `getVehicleId` lookup shared by routes and services |
| `server/src/services/symptomService.js` | Symptom CRUD, row shaping, document links, and exported `mapSymptomCore` |
| `server/src/services/procedureService.js` | Procedure CRUD, row shaping, document links, and exported `mapProcedureCore` |
| `server/src/services/noteService.js` | Note CRUD, related-entity validation, and canonical `mapNoteRow` |
| `server/src/services/procedureSuggestionService.js` | Grounded procedure suggestions for a symptom |
| `server/src/services/searchService.js` | Symptom/procedure/note keyword search + filter options; reuses entity/core mappers |
| `server/src/services/attachmentService.js` | Image attachment CRUD + per-entity cleanup |
| `server/src/services/backupService.js`, `databaseSnapshot.js`, `backupArchive.js` | Backup export/restore plumbing (including `verifyBackupArchive`, the test restore, the startup check that runs `scripts/databaseStartupCheck.js` on a throwaway database copy, the manifest's per-file SHA-256 list, and free-space checks); `backupArchive.js` is the in-repo streaming pax `.tar.gz` writer/reader that replaced the system `tar` |
| `server/src/utils/contentDisposition.js` | The ASCII-only `Content-Disposition` for PDF and image downloads: a quoted fallback plus RFC 8187 `filename*`, so a Unicode file name cannot make the route answer 500 |
| `server/src/services/backupStatusService.js` | The "Last backup" note: `backup-status.json` beside the database file, deliberately outside the database and every archive so a restore cannot rewind it; re-derives file-found / verified / stale on each read |
| `server/src/services/agent/*` | Repair Planner (see above) |
| `server/src/scripts/*` | CLI entry points for `npm run import/backup/restore/backup:drill/embed:backfill/eval:*` |
| `client/src/lib/apiClient.js` | `requestJson` fetch wrapper + attachment/link helpers |
| `client/src/pages/*.jsx` | One page per feature; tests co-located |

## Design Decisions and Trade-offs

- **Node's built-in SQLite instead of an npm driver.** Zero native-module install pain; the cost is a hard Node `>=24 <25` requirement.
- **One SQLite file + a folder instead of a database server.** Perfect for a single-user local app, and it makes a backup simple: a consistent `VACUUM INTO` snapshot of the database plus a tar of the uploads folder (never a raw copy of the `.db` file, which can miss rows still in its `-wal`). The trade-off is that restore requires stopping the server, and there is no concurrent multi-writer story.
- **Raw `fetch` + dependency injection instead of the OpenAI SDK / an agents framework.** Fewer dependencies to break, and the whole AI pipeline is testable offline with mock clients. The cost is some hand-rolled plumbing (SSE parsing in `openAiResponsesClient.js`) that an SDK would provide.
- **In-memory cosine scan instead of a vector database.** For one vehicle's worth of PDFs the chunk count is small; a linear scan is simple and fast enough. This deliberately would not scale to a huge corpus — and doesn't need to.
- **Embeddings as a separate manual step (`embed:backfill`) instead of embedding at upload time.** Uploads stay fast and never fail because OpenAI is down; keyword search works immediately. The cost: semantic ranking is missing until you run the backfill (the Documents page shows an embedding-pending indicator).
- **Refusal over guessing.** Ask answers `not_found` when retrieval finds nothing useful, and also when none of the model's claims verifies. For torque specs and safety-critical repair facts, a wrong confident answer is worse than no answer.
- **Deterministic agent tools, server-rendered plan.** The Repair Planner's tools are plain functions, so the structured artifacts the UI renders never depend on model randomness. The narrative is not model prose either: the model's own text is discarded, and `done.text` is rendered by the server from the claims that passed verification. What still varies run to run is which claims the model proposes, and so which of them verify.
- **Pragmatic typecheck.** `tsconfig.json` runs `checkJs` over the whole `server/src` tree (plus a curated set of tests) with several strict-family flags, but full `strict` (`strictNullChecks`/`noImplicitAny`) stays off so plain-JS code isn't drowned in annotations. Trade-off: a green `typecheck` is broad coverage, not exhaustive null/any safety.

## Known Risks and Weak Spots

Documented honestly so they don't surprise anyone:

- **Loopback by default; no authentication.** The server binds to `127.0.0.1` unless `NETWORK_MODE=1` is set (`config.host`), so it is unreachable off-host until network access is a deliberate opt-in. There is still no login, so once network mode is on, anyone who can reach the port can read all data, upload/delete documents, and spend the OpenAI budget — enable it only on trusted networks. The AI rate limiter (one instance shared by `/api/ask`, `/api/repair-plan`, and the suggested-procedures route, keyed by client address) caps burn rate but is not access control. The request gate (`middleware/requestGuard.js`) protects against other **web pages** in the same browser — a Host the machine does not answer to gets `421`, a cross-site write `403` — but not against **devices**: in network mode, anything on the Wi-Fi or tailnet that can reach the port can use every route, because a non-browser client sends no cross-site headers. The backup export is the one route that stays host-only: it refuses any request that is not from a loopback address with a loopback `Host` and no proxy forwarding headers, which also rules out `tailscale serve`. Never expose the app publicly (no port-forward, no `tailscale funnel`) without HTTPS + auth in front.
- **"Verified" is narrower than it sounds.** It means a quote is in *some* uploaded PDF and its numbers match, not that the PDF is right, applies to this car, or was a factory manual. See [What *verified* means](#what-verified-means).
- **Typecheck is not fully strict** (see the trade-off above) — it catches shape and typo errors across `server/src` but not every null/any hazard. Lint covers the whole `server/` tree and `client/src`.
- **The embedding cache and retrieval scan are in-memory and linear.** Fine at this scale; a 100× larger corpus would need re-thinking (and is out of scope).
- **OCR depends on external tools.** Locally, Tesseract/Poppler must be installed on the machine running the backend or scanned-PDF OCR silently degrades (`ocr_unavailable:` status). The Docker image installs `poppler-utils` and `tesseract-ocr`, so containers are covered.
- **Restore requires a stopped server.** The running app holds a live SQLite connection; restore replaces the file on disk. The restore CLI is fail-closed (validate → snapshot → atomic swap → rollback), but it can't protect against restoring while the server is writing.
- **`file_md5` is a duplicate-detection key, not a security control.** MD5 collisions are not a realistic concern for personal PDFs, but don't reuse it as an integrity guarantee.
- **Server runtime dependencies audit clean** (`npm --prefix server audit` → 0 vulnerabilities). Keep multer ≥ 2.4.0, the first release clear of its field-name and aborted-upload DoS advisories (the lockfile resolves 2.4.0 within the `^2.2.0` range), and pdfjs-dist ≥ 6.2.108. pdfjs-dist 6.x has no `isEvalSupported` option because it no longer evaluates code from PDFs.
- **The audit can't see one multer limit.** Both upload routes cap `files`/`fields`/`parts` in addition to `fileSize`, and also set `fieldArrayIndexLimit: 0`. multer leaves that limit off by default. Without it, a field name like `items[4294967294]` still pins the CPU (GHSA-535w-7cp7-47q4) even though `npm audit` reports multer clean. Keep all of these when bumping deps.
- **Client dependencies audit clean too, dev tooling included** (`npm --prefix client audit` → 0 vulnerabilities). Keep vitest ≥ 4.1.11: Vitest 3 requires `tinypool` 1.x, every 1.x release is affected, and 4.x drops it. Do not run `npm audit fix --force` — it jumps straight to the newest major version (it proposed Vitest 5 when 4.1.11 was the fix). See [local-development.md](local-development.md).
- **Cloud docs describe an *intended* deployment.** Nothing in this branch proves a live GCE deployment exists.

## Deployment Shape

The intended Google Cloud path:

1. Build the Docker image (`Dockerfile`: Node 24 build stage → slim runtime with the OCR tools installed, client built into the image, server dev deps pruned).
2. Push to Google Artifact Registry.
3. Run on one Google Compute Engine VM.
4. Mount a persistent VM folder into the container at `/data` for `DATABASE_FILE` and `UPLOADS_DIR`.

Cloud Run is not the target because the app depends on a local SQLite file and local uploads; it could be reconsidered only after a storage redesign. Details: [gcp-deployment.md](gcp-deployment.md).

## Not in the Current App

- login or user accounts
- cloud sync
- multi-vehicle UI
- general AI chat outside uploaded documents
- vector database
- automatic (unattended) restore from backup export
- Ask AI's question text or answers in the URL. A repair answer is generated content, not a view identity: putting the question in the query string would make a shared or reloaded link either an unanswered box or a silent second model call against the daily budget. The Ask panel's state stays in the component.
