# Changelog

Entries list pull requests merged into `main`, grouped by the week (Monday to Sunday) of the
merge. Merging is not the same as being applied to the owner's live library or being validated on
it; where a change acts on data, the roadmap's "Plan of record" section says which of those has
happened.

## Week of 2026-12-21

### Highlights

- Ask refuses a table number it cannot tie to a unit. Under a header of several units (`N*m kgf*cm ft.*lbf`), a number in a row that cannot be matched to the columns now verifies in no unit; before, it could verify in another column's (N4-U9). On a copy of the library, 334 table claims were newly refused, 259 wrong and 75 correct. A header that repeats each of three or more units side by side is read instead, which recovers 26 of the 75 ([PR #215](https://github.com/Dale1996-code/corolla-fix-helper/pull/215)).
- The Repair Planner no longer calls a plan verified or Ready because the few facts it holds check out (PL-1). `evidenceStatus: "verified"` is renamed `facts_verified` (**API change**), every completed plan and saved checklist says the procedure is not confirmed complete (`procedureCompleteness: "not_confirmed"`), and no plan reaches `ready` ([PR #216](https://github.com/Dale1996-code/corolla-fix-helper/pull/216)).
- A planner figure must match its task under every statement kind, and a repair task's evidence must name its part, so "Engine coolant capacity" no longer covers "Change the engine oil" (PL-3). A neighbouring part's honest figure now needs a quote that also names the task's part ([PR #217](https://github.com/Dale1996-code/corolla-fix-helper/pull/217)).
- Development principles for Claude and Codex are in `AGENTS.md` and `CLAUDE.md` ([PR #212](https://github.com/Dale1996-code/corolla-fix-helper/pull/212)).
- The three rules above were measured offline only; no paid model run was made.

### Key PR Links

- [PR #217: fix(planner): a figure must match its task under every statement kind (PL-3)](https://github.com/Dale1996-code/corolla-fix-helper/pull/217)
- [PR #216: feat(planner): separate verified facts from a complete procedure (PL-1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/216)
- [PR #215: fix(ask): refuse table numbers whose unit column cannot be placed (N4-U9)](https://github.com/Dale1996-code/corolla-fix-helper/pull/215)
- [PR #212: docs: establish development principles for Claude and Codex](https://github.com/Dale1996-code/corolla-fix-helper/pull/212)

## Week of 2026-12-07

### Highlights

- Backups and restores no longer use any system `tar`. Windows' `tar.exe` crashed on file names it could not convert to the ANSI code page (four uploaded PDFs carry "❗️"), so no backup of the real library had ever succeeded. `server/src/services/backupArchive.js` now writes and reads a standard pax `.tar.gz` with UTF-8 names itself, the manifest lists every file's SHA-256 and the documents whose PDF was already missing, extraction follows a strict allow-list, and the test restore and restore run this version's startup steps on a throwaway copy of the database before trusting it. A backup's `database/` folder must now hold exactly one file (an older defect could install a backup without the rows in its `-wal`). One restore runs at a time (`<DATABASE_FILE>.restore-lock`). The backup drill now uses emoji, em-dash, Cyrillic/CJK, and long file names ([PR #214](https://github.com/Dale1996-code/corolla-fix-helper/pull/214)).
- PDF and image downloads send an ASCII-only `Content-Disposition` with an RFC 8187 `filename*`, so the five documents whose names hold characters outside Latin-1 open instead of answering 500. Uploads read file names as UTF-8 (`defParamCharset`), and document downloads always send `Content-Type: application/pdf` with `nosniff` ([PR #214](https://github.com/Dale1996-code/corolla-fix-helper/pull/214)).
- Validated on an isolated copy of the real library (recorded in the roadmap's N10 entry). A backup of the live library made on 2026-12-11 was re-tested on 2026-12-26 and matches it.

### Key PR Links

- [PR #214: fix(backup): in-repo pax tar.gz backups, verified restore, and UTF-8 PDF download names](https://github.com/Dale1996-code/corolla-fix-helper/pull/214)

## Week of 2026-11-30

### Highlights

- Soft archive (roadmap N10): `documents.archived_at` takes a document out of Ask, the planner, procedure suggestions, keyword search, pickers, the Documents list, and the dashboard through one predicate, without deleting or rewriting anything, and restore is exact. `npm run library:archive` validates the whole request before opening the database, dry-runs read-only by default, writes one journalled transaction per run (migrations 009 and 010), and prints the exact Undo. Ask, the planner, and suggestions discard a result if a source they used was archived, restored, or deleted during the request ([PR #211](https://github.com/Dale1996-code/corolla-fix-helper/pull/211)). The Documents-page interface is deferred by owner decision.
- The roadmap records N10 Stage 1 (138 visually verified duplicates archived on the live library on 2026-12-02) and two defects found doing it: the Windows `tar` crash and the PDF-download 500, both since fixed by PR #214 ([PR #213](https://github.com/Dale1996-code/corolla-fix-helper/pull/213)).

### Key PR Links

- [PR #213: docs(roadmap): N10 Stage 1 done; record the backup tar and PDF-download defects](https://github.com/Dale1996-code/corolla-fix-helper/pull/213)
- [PR #211: feat(library): soft-archive documents out of the active library (server + CLI)](https://github.com/Dale1996-code/corolla-fix-helper/pull/211)

## Week of 2026-11-23

### Highlights

- Ask refuses a plain claim for an unmarked figure that the manual follows directly with a comparison against "the maximum", "the minimum", or "the limit": in that layout the printed number is the limit, not the normal value (R3, `row_mismatch` / `qualifier_after_figure`). It only adds rejections ([PR #202](https://github.com/Dale1996-code/corolla-fix-helper/pull/202)).
- Under a header of several units (`N*m kgf*cm ft.*lbf`), a bare table number now counts only in its own column's unit, so the kgf·cm cell can no longer verify as N·m (N4-U). On a copy of the library, wrong-unit accepts on 183 real quotes went 335 → 0 with no correct claim newly rejected. Rows the reader cannot place were pinned as the `N4-U9` `todo` row, since closed by PR #215 ([PR #209](https://github.com/Dale1996-code/corolla-fix-helper/pull/209)).
- The planner no longer accepts a drive-belt figure for a "Replace the timing belt" task: a shared word stops counting when the evidence prints it only with a different modifier than the task (`subject_missing`, `numeric_spec` only) ([PR #203](https://github.com/Dale1996-code/corolla-fix-helper/pull/203)). What the task-subject check still cannot see is pinned as `todo` rows, tests and docs only ([PR #206](https://github.com/Dale1996-code/corolla-fix-helper/pull/206)).
- The `fuel-injector-resistance` answer-eval case also checks its verified claims, built on an invented fixture ([PR #205](https://github.com/Dale1996-code/corolla-fix-helper/pull/205)); the roadmap records it ([PR #208](https://github.com/Dale1996-code/corolla-fix-helper/pull/208)).
- The owner's manual spot-check of the planner 6-pilot is recorded ([PR #200](https://github.com/Dale1996-code/corolla-fix-helper/pull/200)), and the planner eval spec header says which phases have shipped ([PR #201](https://github.com/Dale1996-code/corolla-fix-helper/pull/201)).
- Maintenance: `docs/evals/*.md` check out with LF on every platform, which fixed a Windows-only report-test failure ([PR #204](https://github.com/Dale1996-code/corolla-fix-helper/pull/204)); body-parser, multer, qs, minimatch, and Vitest advisories patched inside their current major lines, `npm audit` 0 in root, server, and client ([PR #207](https://github.com/Dale1996-code/corolla-fix-helper/pull/207)).

### Key PR Links

- [PR #209: fix(ask): tie a bare table number to its own unit column (N4-U)](https://github.com/Dale1996-code/corolla-fix-helper/pull/209)
- [PR #208: docs(roadmap): the 1b injector eval check is delivered (#205)](https://github.com/Dale1996-code/corolla-fix-helper/pull/208)
- [PR #207: fix(deps): patch body-parser, multer, qs, minimatch and Vitest advisories](https://github.com/Dale1996-code/corolla-fix-helper/pull/207)
- [PR #206: test(planner): pin what the task-subject check still cannot see](https://github.com/Dale1996-code/corolla-fix-helper/pull/206)
- [PR #205: feat(evals): check the injector case against its verified claims](https://github.com/Dale1996-code/corolla-fix-helper/pull/205)
- [PR #204: fix(repo): check out docs/evals/*.md with LF on every platform](https://github.com/Dale1996-code/corolla-fix-helper/pull/204)
- [PR #203: fix(planner): a drive belt no longer grounds a timing-belt spec (roadmap N9)](https://github.com/Dale1996-code/corolla-fix-helper/pull/203)
- [PR #202: fix(ask): refuse an unmarked figure the manual then compares with its limit (R3)](https://github.com/Dale1996-code/corolla-fix-helper/pull/202)
- [PR #201: docs(evals): planner eval spec header reflects Phases 1-5 done and the Phase 6 pilot](https://github.com/Dale1996-code/corolla-fix-helper/pull/201)
- [PR #200: docs(evals): record the owner's 6-pilot spot-check (spec 7.3)](https://github.com/Dale1996-code/corolla-fix-helper/pull/200)

## Week of 2026-11-16

### Highlights

- Ask reads a cut quote's header unit in the cited chunk, so a quote that starts below `Torque (N·m):` cannot hide the unit a claim dropped ([PR #188](https://github.com/Dale1996-code/corolla-fix-helper/pull/188)).
- Repair Planner evaluation (N9), the rest of the tooling: the agent's instruction text is exported so a capture can record which prompt it ran (P-2, [PR #190](https://github.com/Dale1996-code/corolla-fix-helper/pull/190)); a planner capture format and free offline `eval:planner:replay`, which reached `main` through [PR #193](https://github.com/Dale1996-code/corolla-fix-helper/pull/193) because the stacked [PR #191](https://github.com/Dale1996-code/corolla-fix-helper/pull/191) merged into its base branch rather than `main`; a read-only corpus survey ([PR #194](https://github.com/Dale1996-code/corolla-fix-helper/pull/194)); the paid capture tool, a dry run by default with mandatory run and request limits, and the baseline report ([PR #195](https://github.com/Dale1996-code/corolla-fix-helper/pull/195)); 30 owner-confirmed facts for scenarios S1 and S2 (decision D11, [PR #196](https://github.com/Dale1996-code/corolla-fix-helper/pull/196)); a judge that sees a fact split across a heading or a table row ([PR #197](https://github.com/Dale1996-code/corolla-fix-helper/pull/197)).
- The one-run planner pilot (6-pilot, one S1 run, 11 provider requests, no critical finding) is recorded in the baseline log ([PR #198](https://github.com/Dale1996-code/corolla-fix-helper/pull/198)), and its two tool follow-ups landed: the capture tool works on a checksummed copy and no longer changes the snapshot, and the report names which false-rejection count is claims and which is facts ([PR #199](https://github.com/Dale1996-code/corolla-fix-helper/pull/199)).
- The roadmap and this changelog were brought up to PR #187 ([PR #189](https://github.com/Dale1996-code/corolla-fix-helper/pull/189)).
- A figure must keep a unit the manual prints apart from it. A number whose unit sits once in a table header (`Torque (N·m): bolt 37`) or in the next cell (`Bolt | 37 | N·m`) can no longer be restated without that unit: Ask rejects it as `unit_missing`, and the planner rejects a claim covering such a figure but none of its units as `unit_not_stated`. A bare printing of the same number elsewhere ("terminal 1" beside "1 V") no longer excuses a unitless claim ([PR #187](https://github.com/Dale1996-code/corolla-fix-helper/pull/187)).
- Planner `todo` rows now guard the unit-apart cases, and a ± tolerance cut is pinned ([PR #186](https://github.com/Dale1996-code/corolla-fix-helper/pull/186)).

### Key PR Links

- [PR #199: Planner eval: capture never changes the snapshot; name the two false-rejection counts](https://github.com/Dale1996-code/corolla-fix-helper/pull/199)
- [PR #198: docs(evals): record the planner 6-pilot in the baseline log (eval Phase 6)](https://github.com/Dale1996-code/corolla-fix-helper/pull/198)
- [PR #197: fix(evals): planner judge sees a fact split across a heading or a table row](https://github.com/Dale1996-code/corolla-fix-helper/pull/197)
- [PR #196: feat(evals): owner-confirmed D11 facts for S1 and S2 (planner eval Phase 4, Stage B)](https://github.com/Dale1996-code/corolla-fix-helper/pull/196)
- [PR #195: feat(evals): paid planner capture tool and baseline report (eval Phase 5)](https://github.com/Dale1996-code/corolla-fix-helper/pull/195)
- [PR #194: Planner eval Phase 4, Stage A: read-only corpus survey (S1, S2, S8)](https://github.com/Dale1996-code/corolla-fix-helper/pull/194)
- [PR #193: feat(evals): planner capture format and offline replay (eval Phase 3), integrated into main](https://github.com/Dale1996-code/corolla-fix-helper/pull/193)
- [PR #190: refactor(planner): export the agent's instruction text (eval Phase 3, P-2)](https://github.com/Dale1996-code/corolla-fix-helper/pull/190)
- [PR #189: docs: refresh the roadmap and catch up the changelog through PR #187](https://github.com/Dale1996-code/corolla-fix-helper/pull/189)
- [PR #188: fix(ask): read a cut quote's header unit in the cited chunk](https://github.com/Dale1996-code/corolla-fix-helper/pull/188)
- [PR #187: fix(evidence): a figure must keep a unit printed in its header or next cell](https://github.com/Dale1996-code/corolla-fix-helper/pull/187)
- [PR #186: test(planner): guard the unit-apart todo rows and pin a ± tolerance cut](https://github.com/Dale1996-code/corolla-fix-helper/pull/186)

## Week of 2026-11-09

### Highlights

- The Repair Planner evaluation suite (N9) has its free half: scenarios, a recorder at the agent's seams, a scripted model, and invented corpora ([PR #177](https://github.com/Dale1996-code/corolla-fix-helper/pull/177)), then a judge that names which layer failed for each fact, an outcome ledger, and negative tests ([PR #178](https://github.com/Dale1996-code/corolla-fix-helper/pull/178)). Nothing in it makes a paid call or changes planner behavior.
- `npm run backup` writes an archive to a folder you choose, test-restores it, and records it, and Settings shows a **Last backup** panel that reads `unknown` rather than "safe" when it cannot confirm ([PR #179](https://github.com/Dale1996-code/corolla-fix-helper/pull/179)). The Google Cloud guide now sets `NETWORK_MODE=1` with a loopback-only port mapping and replaces the public test with an SSH tunnel or `tailscale serve` ([PR #180](https://github.com/Dale1996-code/corolla-fix-helper/pull/180)).
- N5 P2: migration `008_document_chunk_applicability_scope` stores each chunk's applicability scope, written with the chunk rebuild, and `npm run backfill:applicability` fills the existing library offline (a dry run by default). On a copy of the library 20,447 of 20,447 chunks were tagged and every embedding was unchanged. Nothing reads the scope yet ([PR #182](https://github.com/Dale1996-code/corolla-fix-helper/pull/182)).
- N8 slice 1: `npm run diagnose:document-health` is a read-only report of documents needing attention (missing PDF, zero chunks, failed extraction, OCR needed or used, chunks missing the current embedding version) ([PR #181](https://github.com/Dale1996-code/corolla-fix-helper/pull/181)).
- Units in the evidence checks: the planner rejects a claim that stops before its figure's unit (`unit_cut`, "torque to 37" from "37 N·m") ([PR #183](https://github.com/Dale1996-code/corolla-fix-helper/pull/183)), reading units Ask does not know and pinning range cuts ([PR #184](https://github.com/Dale1996-code/corolla-fix-helper/pull/184)); Ask rejects a figure stated without the unit its quote prints (`unit_missing`) ([PR #185](https://github.com/Dale1996-code/corolla-fix-helper/pull/185)).

### Key PR Links

- [PR #185: fix(ask): reject a figure stated without the unit its quote prints (unit_missing)](https://github.com/Dale1996-code/corolla-fix-helper/pull/185)
- [PR #184: fix(planner): unit_cut reads units Ask does not know, and pins range cuts](https://github.com/Dale1996-code/corolla-fix-helper/pull/184)
- [PR #183: fix(planner): reject a claim that cuts a figure off its unit (unit_cut)](https://github.com/Dale1996-code/corolla-fix-helper/pull/183)
- [PR #182: N5 P2: persist each chunk's applicability scope (migration 008 + backfill)](https://github.com/Dale1996-code/corolla-fix-helper/pull/182)
- [PR #181: feat(n8): read-only diagnose:document-health report (slice 1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/181)
- [PR #180: docs(gcp): make the Docker command reachable and keep the app private](https://github.com/Dale1996-code/corolla-fix-helper/pull/180)
- [PR #179: feat(backup): npm run backup and a Last backup panel in Settings](https://github.com/Dale1996-code/corolla-fix-helper/pull/179)
- [PR #178: test(planner): eval judge, ledgers, and tier-A negatives (eval Phase 2b)](https://github.com/Dale1996-code/corolla-fix-helper/pull/178)
- [PR #177: test(planner): scenarios, injected runner and scripted model (eval Phase 2a)](https://github.com/Dale1996-code/corolla-fix-helper/pull/177)

## Week of 2026-11-02

### Highlights

- A specification for the Repair Planner evaluation system ([PR #174](https://github.com/Dale1996-code/corolla-fix-helper/pull/174)) and its first two phases: importing the planner's pure tools no longer opens a database, because the default retriever now loads lazily ([PR #175](https://github.com/Dale1996-code/corolla-fix-helper/pull/175)), and tests pin everything the planner does before the model runs, with `todo` rows for the measured gaps ([PR #176](https://github.com/Dale1996-code/corolla-fix-helper/pull/176)).
- The backup and restore guide, and the restore text on the Settings page, now match the code: a relative archive path is looked up under `server/`, the safety copy is made at the swap step, and a rollback can itself fail, in which case the CLI prints recovery steps ([PR #171](https://github.com/Dale1996-code/corolla-fix-helper/pull/171), [PR #172](https://github.com/Dale1996-code/corolla-fix-helper/pull/172)).
- Four load-sensitive client page tests got their own timeout after a starved CI runner tripped Vitest's 5 s default on tests that pass in 0.1–0.4 s locally ([PR #173](https://github.com/Dale1996-code/corolla-fix-helper/pull/173)).

### Key PR Links

- [PR #176: test(planner): pin pre-model behavior (eval Phase 1b)](https://github.com/Dale1996-code/corolla-fix-helper/pull/176)
- [PR #175: refactor(planner): load the default retriever lazily (eval Phase 1a)](https://github.com/Dale1996-code/corolla-fix-helper/pull/175)
- [PR #174: docs: propose a Repair Planner evaluation system (draft spec for review)](https://github.com/Dale1996-code/corolla-fix-helper/pull/174)
- [PR #173: test(client): give four load-sensitive page tests their own timeout](https://github.com/Dale1996-code/corolla-fix-helper/pull/173)
- [PR #172: fix(settings): make restore guidance match the restore CLI](https://github.com/Dale1996-code/corolla-fix-helper/pull/172)
- [PR #171: docs: make backup-restore guide match the backup and restore code](https://github.com/Dale1996-code/corolla-fix-helper/pull/171)

## Week of 2026-10-26

### Highlights

- The Ask verifier reads tables the way a person does. A quote printing several table rows is checked row by row (`row_mismatch`), and the `lmp.` spelling of the Imperial unit is read, never as US (S1 and F3; measured offline on a generated corpus, wrong-row false passes fell from 12,098 to 165) ([PR #167](https://github.com/Dale1996-code/corolla-fix-helper/pull/167)). The answer prompt asks for row-scoped claims, and a condition the claim states must be printed beside its figure ([PR #169](https://github.com/Dale1996-code/corolla-fix-helper/pull/169)). In a table that prints its column header once, a figure is tied to its column ([PR #170](https://github.com/Dale1996-code/corolla-fix-helper/pull/170)). A viscosity grade is matched by equality, never as a substring ([PR #166](https://github.com/Dale1996-code/corolla-fix-helper/pull/166)). The two live answer evals on the new prompt held the verified gate at 14/14 (overall 39/47, then 37/47).
- N7's record pages are done: Procedures and Notes now page, filter, and sort on the server, every link picker searches 25 at a time instead of listing the library, Notes gained `GET /api/notes/:id`, and a payload-budget test keeps a page the same size at 1,500 records as at 100 ([PR #167](https://github.com/Dale1996-code/corolla-fix-helper/pull/167)).
- Two fixes: deep links now work when the app is installed under a dot-folder, where the single-page-app fallback used to return 404 ([PR #167](https://github.com/Dale1996-code/corolla-fix-helper/pull/167)); and the keyword box and a filter changed at the same moment no longer undo each other's URL write (issue #164, [PR #165](https://github.com/Dale1996-code/corolla-fix-helper/pull/165)).
- `npm run verify` runs CI's steps locally in CI's order (everything except the backup drill), and `CLAUDE.md` documents the verification workflow ([PR #168](https://github.com/Dale1996-code/corolla-fix-helper/pull/168)).

### Key PR Links

- [PR #170: feat(ask): tie a figure to the column its cell sits under (F4)](https://github.com/Dale1996-code/corolla-fix-helper/pull/170)
- [PR #169: feat(ask): row-scoped claims prompt and figure-scoped condition checks (F1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/169)
- [PR #168: chore: add npm run verify and document the verification workflow](https://github.com/Dale1996-code/corolla-fix-helper/pull/168)
- [PR #167: N7 server paging for Procedures and Notes, row-aware Ask verifier, SPA deep-link fix](https://github.com/Dale1996-code/corolla-fix-helper/pull/167)
- [PR #166: fix(ask): verify a viscosity grade by equality, never as a substring](https://github.com/Dale1996-code/corolla-fix-helper/pull/166)
- [PR #165: fix: keyword box and filter URL writes no longer overwrite each other (#164)](https://github.com/Dale1996-code/corolla-fix-helper/pull/165)

## Week of 2026-10-19

### Highlights

- Acted on the 2026-10-18 full review, one stage per PR. The audit's evidence and safety findings became oracle tests, the unfixed ones marked `todo` ([PR #147](https://github.com/Dale1996-code/corolla-fix-helper/pull/147)). Restore now swaps folders by rename and reports what it actually did, and stopping the server checkpoints the WAL into the `.db` file ([PR #148](https://github.com/Dale1996-code/corolla-fix-helper/pull/148)). The Ask verifier fails closed: a claimed number must be printed in its quote in the same unit, with no tolerance or conversion (owner decision D1) ([PR #149](https://github.com/Dale1996-code/corolla-fix-helper/pull/149)), and Ask shows that printed figure beside each verified claim ([PR #151](https://github.com/Dale1996-code/corolla-fix-helper/pull/151)). A request gate stands in for the missing login: unknown `Host` → 421, cross-site write → 403, a body that is not JSON or multipart → 415, and unhandled errors as JSON ([PR #150](https://github.com/Dale1996-code/corolla-fix-helper/pull/150)).
- Repair Planner verification keeps a claim's meaning: negation, range, whole-clause, and task-subject checks, plus whole-word tool and part matching ([PR #152](https://github.com/Dale1996-code/corolla-fix-helper/pull/152)). Its stream frames no longer carry model arguments or provider error bodies, searches and tool calls per turn have fixed bounds, embedding requests time out and count against the daily ceiling (owner decision D4), and the defeat gate runs inside the planner as well as at its route ([PR #155](https://github.com/Dale1996-code/corolla-fix-helper/pull/155)).
- Wheel, tire, CV-axle, hub-bearing, and exhaust jobs now block a Ready rating, and the defeat gate's "how does … work" exemption no longer pardons a defeat request ([PR #153](https://github.com/Dale1996-code/corolla-fix-helper/pull/153)). Tests never read `server/.env`, CI is hardened, a time-zone-dependent test is fixed, and the repo has an `.nvmrc` ([PR #154](https://github.com/Dale1996-code/corolla-fix-helper/pull/154)).
- Started N5 (applicability): migration `006_vehicle_applicability_profile` and a **Variant details** section on Settings ([PR #156](https://github.com/Dale1996-code/corolla-fix-helper/pull/156)), then a deterministic tagger and `npm run diagnose:applicability` report that classify which engine a manual passage is scoped to. Nothing uses the tagger yet ([PR #157](https://github.com/Dale1996-code/corolla-fix-helper/pull/157)).
- Data integrity (audit Stage 4-D2): a document's extraction and chunk rebuild save in one transaction, deleting a symptom or procedure unlinks its notes, an upload whose bytes are not a PDF is refused, and a web upload records its MD5 so a duplicate gets a 409, with migration `007_backfill_upload_file_md5` hashing older documents ([PR #158](https://github.com/Dale1996-code/corolla-fix-helper/pull/158)).
- Answer capture and offline replay (audit Stage 1b): `npm run eval:capture` records the answer evals' model replies, and `npm run eval:replay` re-verifies a capture for free and lists every verdict that changed ([PR #159](https://github.com/Dale1996-code/corolla-fix-helper/pull/159)).
- Documentation truth pass (audit Stage 7), in two parts: the roadmap, the model-written-text channels, the environment-variable docs, and this changelog ([PR #160](https://github.com/Dale1996-code/corolla-fix-helper/pull/160)); then the trust model ("what *verified* means"), what `not_found` means, the Ask and planner diagrams, and the shared rate limiter ([PR #161](https://github.com/Dale1996-code/corolla-fix-helper/pull/161)).
- N7 began: the Documents and Symptoms pages page, filter, and sort on the server, and their link pickers search instead of listing every record ([PR #162](https://github.com/Dale1996-code/corolla-fix-helper/pull/162), [PR #163](https://github.com/Dale1996-code/corolla-fix-helper/pull/163)).

### Key PR Links

- [PR #163: feat(n7): server-side paging, filtering, and sorting for the Symptoms page](https://github.com/Dale1996-code/corolla-fix-helper/pull/163)
- [PR #162: feat(n7): server-side pagination, filtering, and sorting for the Documents page](https://github.com/Dale1996-code/corolla-fix-helper/pull/162)
- [PR #161: docs: truth pass part 2 - trust model, not_found, diagrams, rate limiter (audit Stage 7)](https://github.com/Dale1996-code/corolla-fix-helper/pull/161)
- [PR #160: docs: truth pass on roadmap, model-prose channels, env vars, changelog (audit Stage 7)](https://github.com/Dale1996-code/corolla-fix-helper/pull/160)
- [PR #159: feat(evals): answer capture and offline replay (audit Stage 1b, 4B-11)](https://github.com/Dale1996-code/corolla-fix-helper/pull/159)
- [PR #158: Audit Stage 4-D2: data integrity (1B-03, 1B-04, 1B-05, 2A-09) + migration 007](https://github.com/Dale1996-code/corolla-fix-helper/pull/158)
- [PR #157: feat(n5): classification-only applicability tagger and report (N5 P1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/157)
- [PR #156: feat(n5): vehicle variant details and migration 006 (N5 P0)](https://github.com/Dale1996-code/corolla-fix-helper/pull/156)
- [PR #155: fix(planner): close SSE and error leaks, bound planner and embedding spend (audit Stage 5-E1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/155)
- [PR #154: fix(test): global .env isolation for tests, CI hardening, TZ-safe test, .nvmrc (audit Stage 9)](https://github.com/Dale1996-code/corolla-fix-helper/pull/154)
- [PR #153: fix(safety): safety classifier and defeat gate (audit Stage 6)](https://github.com/Dale1996-code/corolla-fix-helper/pull/153)
- [PR #152: fix(planner): meaning-preserving claim verification (audit Stage 5-E2)](https://github.com/Dale1996-code/corolla-fix-helper/pull/152)
- [PR #151: feat(ask): show the manual's printed figure beside each verified claim (D1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/151)
- [PR #150: fix(security): request gate for the no-login app (Stage 3)](https://github.com/Dale1996-code/corolla-fix-helper/pull/150)
- [PR #149: fix(ask): make the evidence verifier fail closed (audit Stage 2)](https://github.com/Dale1996-code/corolla-fix-helper/pull/149)
- [PR #148: fix: rename-only restore and clean SQLite shutdown (Stage 4-D1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/148)
- [PR #147: test: evidence and safety oracles, audit findings as todo tests (Stage 1a)](https://github.com/Dale1996-code/corolla-fix-helper/pull/147)

## Week of 2026-10-05

### Highlights

- N4: volts, millivolts, ohms, kilohms, amps, and milliamps must equal the printed value, with no tolerance ([PR #140](https://github.com/Dale1996-code/corolla-fix-helper/pull/140)), and the `A` and `mA` symbols are detected, counting only toward current claims ([PR #146](https://github.com/Dale1996-code/corolla-fix-helper/pull/146)).
- Cleared every dependency advisory in the root, server, and client lockfiles: `brace-expansion` and `shell-quote` ([PR #141](https://github.com/Dale1996-code/corolla-fix-helper/pull/141)), `multer`, `proxy-addr`, and `qs` ([PR #142](https://github.com/Dale1996-code/corolla-fix-helper/pull/142)), `pdfjs-dist` 6.2.108 ([PR #143](https://github.com/Dale1996-code/corolla-fix-helper/pull/143)), a client lockfile refresh ([PR #144](https://github.com/Dale1996-code/corolla-fix-helper/pull/144)), and Vitest 4.1.11 ([PR #145](https://github.com/Dale1996-code/corolla-fix-helper/pull/145)).

### Key PR Links

- [PR #146: Check A and mA current symbols, scoped to current claims (N4)](https://github.com/Dale1996-code/corolla-fix-helper/pull/146)
- [PR #145: fix(deps): upgrade client to Vitest 4.1.11 (last client advisories)](https://github.com/Dale1996-code/corolla-fix-helper/pull/145)
- [PR #144: fix(deps): clear client production and in-range dev advisories](https://github.com/Dale1996-code/corolla-fix-helper/pull/144)
- [PR #143: fix(deps): upgrade server pdfjs-dist to 6.2.108 (last server advisory)](https://github.com/Dale1996-code/corolla-fix-helper/pull/143)
- [PR #142: fix(deps): clear server multer, proxy-addr and qs advisories](https://github.com/Dale1996-code/corolla-fix-helper/pull/142)
- [PR #141: fix(deps): clear root brace-expansion and shell-quote advisories](https://github.com/Dale1996-code/corolla-fix-helper/pull/141)
- [PR #140: Require electrical values to equal the printed value (N4)](https://github.com/Dale1996-code/corolla-fix-helper/pull/140)

## Week of 2026-09-28

### Highlights

- The Ask subject guard accepts a part name in a different word order ("X of the Y") and lettered parts such as "bolt A", alongside an N1 slice of table-derived eval cases; its live eval (Experiment G) passed 14/14 verified ([PR #138](https://github.com/Dale1996-code/corolla-fix-helper/pull/138)).
- Two test suites that opened the real repair database at import time now use scratch paths, with a guard against it happening again ([PR #139](https://github.com/Dale1996-code/corolla-fix-helper/pull/139)).

### Key PR Links

- [PR #139: test: isolate two suites that opened the real database, and guard it](https://github.com/Dale1996-code/corolla-fix-helper/pull/139)
- [PR #138: Fix Ask subject-guard word order and lettered parts; add N1 table evals](https://github.com/Dale1996-code/corolla-fix-helper/pull/138)

## Week of 2026-09-14

### Highlights

- The evidence checks recognize the electrical symbols manuals print — `V`, `mV`, `Ω`, and `kΩ` — case-sensitively, with no conversion between them (N4) ([PR #137](https://github.com/Dale1996-code/corolla-fix-helper/pull/137)).

### Key PR Links

- [PR #137: Recognize electrical unit symbols in evidence checks](https://github.com/Dale1996-code/corolla-fix-helper/pull/137)

## Week of 2026-09-07

### Highlights

- The Ask subject guard covers voltage, resistance, rpm, and temperature as well, and each Ask answer now states what verification does and does not check (first N4 slice) ([PR #136](https://github.com/Dale1996-code/corolla-fix-helper/pull/136)).

### Key PR Links

- [PR #136: Extend Ask evidence subject guards](https://github.com/Dale1996-code/corolla-fix-helper/pull/136)

## Week of 2026-08-31

### Highlights

- Planner citations survive into repair history: migration `005_repair_checklist_provenance` and `POST /api/repair-checklists/:id/complete` (N3.2) ([PR #134](https://github.com/Dale1996-code/corolla-fix-helper/pull/134)), then the **Repair History** page and the **Record completed repair** form (N3.3) ([PR #135](https://github.com/Dale1996-code/corolla-fix-helper/pull/135)).

### Key PR Links

- [PR #135: Add N3.3 repair history UI](https://github.com/Dale1996-code/corolla-fix-helper/pull/135)
- [PR #134: Preserve checklist provenance in repair history](https://github.com/Dale1996-code/corolla-fix-helper/pull/134)

## Week of 2026-08-24

### Highlights

- Recorded the post-M2 live answer eval (Experiment B) and finished N2: a valid vision fixture and a written rule for when the paid answer eval runs ([PR #131](https://github.com/Dale1996-code/corolla-fix-helper/pull/131)).
- Ask and the Repair Planner refuse requests to permanently defeat a vehicle safety system, in deterministic code (N2.5) ([PR #132](https://github.com/Dale1996-code/corolla-fix-helper/pull/132)).
- Repair history foundation: migration `004_repair_history` and `/api/repair-history`, with the odometer on the repair record (N3.1) ([PR #133](https://github.com/Dale1996-code/corolla-fix-helper/pull/133)).

### Key PR Links

- [PR #133: Add N3.1 repair history foundation](https://github.com/Dale1996-code/corolla-fix-helper/pull/133)
- [PR #132: Enforce T4 safety-system defeat refusal](https://github.com/Dale1996-code/corolla-fix-helper/pull/132)
- [PR #131: Record post-M2 evaluation and repair N2 eval defects](https://github.com/Dale1996-code/corolla-fix-helper/pull/131)

## Week of 2026-08-17

### Highlights

- Recovered the zero-chunk corpus: zero-chunk documents went from 128 to 13, each remaining one explained (N0) ([PR #126](https://github.com/Dale1996-code/corolla-fix-helper/pull/126)).
- Retrieval returns identical evidence once and caps chunks per logical source (`RETRIEVAL_MAX_CHUNKS_PER_SOURCE`, M2) ([PR #127](https://github.com/Dale1996-code/corolla-fix-helper/pull/127)).
- Grew and corrected the verified answer-eval set (N1) ([PR #128](https://github.com/Dale1996-code/corolla-fix-helper/pull/128)), recorded its corrected-instrument live run ([PR #129](https://github.com/Dale1996-code/corolla-fix-helper/pull/129)), and demoted the engine-mount case that run showed was unstable ([PR #130](https://github.com/Dale1996-code/corolla-fix-helper/pull/130)).

### Key PR Links

- [PR #130: Demote the unstable engine-mount applicability gate](https://github.com/Dale1996-code/corolla-fix-helper/pull/130)
- [PR #129: Record the N1 corrected-instrument live eval](https://github.com/Dale1996-code/corolla-fix-helper/pull/129)
- [PR #128: Grow and strengthen the verified answer-eval set (N1)](https://github.com/Dale1996-code/corolla-fix-helper/pull/128)
- [PR #127: Stop redundant evidence monopolizing retrieval results (M2)](https://github.com/Dale1996-code/corolla-fix-helper/pull/127)
- [PR #126: Fix N0 zero-chunk corpus recovery](https://github.com/Dale1996-code/corolla-fix-helper/pull/126)

## Week of 2026-08-10

### Highlights

- Ask's verifier rejections are reported, sanitized, behind `ASK_DEBUG_METRICS`, so a false rejection can be told apart from "not in the documents" ([PR #123](https://github.com/Dale1996-code/corolla-fix-helper/pull/123)).
- Moved the roadmap into `docs/` ([PR #124](https://github.com/Dale1996-code/corolla-fix-helper/pull/124)), then made the Markdown `docs/roadmap.md` the single current roadmap ([PR #125](https://github.com/Dale1996-code/corolla-fix-helper/pull/125)).

### Key PR Links

- [PR #125: docs: finalize the 2026-2027 roadmap and clarify roadmap history](https://github.com/Dale1996-code/corolla-fix-helper/pull/125)
- [PR #124: docs: move roadmap into docs/ and add 2026-2027 roadmap PDF](https://github.com/Dale1996-code/corolla-fix-helper/pull/124)
- [PR #123: Expose Ask verifier rejections behind ASK_DEBUG_METRICS (#107)](https://github.com/Dale1996-code/corolla-fix-helper/pull/123)

## Week of 2026-08-03

### Highlights

- Brought the Repair Planner evidence contract and real readiness onto `main`; PR #97 had merged into its stacked branch only ([PR #98](https://github.com/Dale1996-code/corolla-fix-helper/pull/98)). Turned Ask's evidence contract on by default and hardened its citations ([PR #99](https://github.com/Dale1996-code/corolla-fix-helper/pull/99)), documented both in `CLAUDE.md` and `AGENTS.md` ([PR #100](https://github.com/Dale1996-code/corolla-fix-helper/pull/100)), and generalized the Ask subject guard beyond torque ([PR #122](https://github.com/Dale1996-code/corolla-fix-helper/pull/122)).
- Repair Planner usability: a real control for the safety acknowledgment ([PR #102](https://github.com/Dale1996-code/corolla-fix-helper/pull/102)), saving a completed plan as a checklist ([PR #109](https://github.com/Dale1996-code/corolla-fix-helper/pull/109)), the AI disclosure and safety warning before generation ([PR #111](https://github.com/Dale1996-code/corolla-fix-helper/pull/111)), and copyable handoff drafts ([PR #112](https://github.com/Dale1996-code/corolla-fix-helper/pull/112)).
- UI fixes from the H-series review: Ask AI pages its document card from the server ([PR #101](https://github.com/Dale1996-code/corolla-fix-helper/pull/101)), every evidence source card opens at its cited page ([PR #108](https://github.com/Dale1996-code/corolla-fix-helper/pull/108)), an unknown URL shows a Not Found page ([PR #110](https://github.com/Dale1996-code/corolla-fix-helper/pull/110)), Settings shows AI status and restore instructions ([PR #113](https://github.com/Dale1996-code/corolla-fix-helper/pull/113)), one product name and one label per feature ([PR #114](https://github.com/Dale1996-code/corolla-fix-helper/pull/114)), view state in the URL ([PR #115](https://github.com/Dale1996-code/corolla-fix-helper/pull/115)), the shared list/detail layout ([PR #116](https://github.com/Dale1996-code/corolla-fix-helper/pull/116), [PR #117](https://github.com/Dale1996-code/corolla-fix-helper/pull/117), [PR #119](https://github.com/Dale1996-code/corolla-fix-helper/pull/119)), and one vocabulary and counter format ([PR #118](https://github.com/Dale1996-code/corolla-fix-helper/pull/118)).
- Closed three open issues: readiness inputs are cloned and frozen in the plan-run store (#103, [PR #120](https://github.com/Dale1996-code/corolla-fix-helper/pull/120)), and a test pins `chunkIndex` 0 for a page's first chunk (#105, [PR #121](https://github.com/Dale1996-code/corolla-fix-helper/pull/121)); PR #122 above closed #106.

### Key PR Links

- [PR #122: Generalize the Ask subject guard beyond torque specifications](https://github.com/Dale1996-code/corolla-fix-helper/pull/122)
- [PR #121: test: pin keyword retrieval chunkIndex 0 for a page's first chunk](https://github.com/Dale1996-code/corolla-fix-helper/pull/121)
- [PR #120: Clone and deep-freeze both readiness inputs in planRunStore.save() (#103)](https://github.com/Dale1996-code/corolla-fix-helper/pull/120)
- [PR #119: docs: document the shared ListDetailLayout convention (H6)](https://github.com/Dale1996-code/corolla-fix-helper/pull/119)
- [PR #118: Copy sweep: one vocabulary and one counter format across the UI](https://github.com/Dale1996-code/corolla-fix-helper/pull/118)
- [PR #117: Harden the H6 list/detail layout after review](https://github.com/Dale1996-code/corolla-fix-helper/pull/117)
- [PR #116: H6: fix list/detail layout clipping across the five record pages](https://github.com/Dale1996-code/corolla-fix-helper/pull/116)
- [PR #115: Put list filters, pagination, and selection in the URL (H7)](https://github.com/Dale1996-code/corolla-fix-helper/pull/115)
- [PR #114: Identity: one product name and one label per feature (H5)](https://github.com/Dale1996-code/corolla-fix-helper/pull/114)
- [PR #113: Settings: surface AI status and CLI restore instructions (H8)](https://github.com/Dale1996-code/corolla-fix-helper/pull/113)
- [PR #112: fix(planner): let each handoff draft be copied to the clipboard (H4)](https://github.com/Dale1996-code/corolla-fix-helper/pull/112)
- [PR #111: fix(planner): show the AI disclosure and safety warning on Repair Planner](https://github.com/Dale1996-code/corolla-fix-helper/pull/111)
- [PR #110: fix(client): render a Not Found page instead of a blank screen](https://github.com/Dale1996-code/corolla-fix-helper/pull/110)
- [PR #109: feat(planner): save a completed repair plan as a checklist](https://github.com/Dale1996-code/corolla-fix-helper/pull/109)
- [PR #108: fix(ask): make every evidence source card openable at its cited page](https://github.com/Dale1996-code/corolla-fix-helper/pull/108)
- [PR #102: fix(planner): give the safety readiness requirement a real acknowledgment control](https://github.com/Dale1996-code/corolla-fix-helper/pull/102)
- [PR #101: fix(search): bound Ask/Search document loading with server pagination](https://github.com/Dale1996-code/corolla-fix-helper/pull/101)
- [PR #100: docs: sync CLAUDE.md and AGENTS.md with PR #93-#99 behavior](https://github.com/Dale1996-code/corolla-fix-helper/pull/100)
- [PR #99: Harden Ask citation and evidence integrity](https://github.com/Dale1996-code/corolla-fix-helper/pull/99)
- [PR #98: Repair Planner PR 2 carry-forward: evidence contract and real readiness](https://github.com/Dale1996-code/corolla-fix-helper/pull/98)

## Week of 2026-07-27

### Highlights

- Implemented the AI/RAG grounding plan with GPT-5 compatibility; its new behaviors shipped behind flags that defaulted off ([PR #93](https://github.com/Dale1996-code/corolla-fix-helper/pull/93)), and the default answer model moved to the pinned `gpt-5.5-2026-04-23` snapshot ([PR #94](https://github.com/Dale1996-code/corolla-fix-helper/pull/94)).
- Wrote the Repair Planner integrity plan ([PR #95](https://github.com/Dale1996-code/corolla-fix-helper/pull/95)) and landed its first half: the trust boundary, canonical tasks, and completion integrity ([PR #96](https://github.com/Dale1996-code/corolla-fix-helper/pull/96)). The second half, the evidence contract and real readiness, merged into the stacked branch ([PR #97](https://github.com/Dale1996-code/corolla-fix-helper/pull/97)) and reached `main` the next week through PR #98.

### Key PR Links

- [PR #97: Repair Planner PR 2: evidence contract and real readiness](https://github.com/Dale1996-code/corolla-fix-helper/pull/97)
- [PR #96: Repair Planner PR 1: trust boundary, canonical tasks, and completion integrity](https://github.com/Dale1996-code/corolla-fix-helper/pull/96)
- [PR #95: docs: corrected Repair Planner integrity plan](https://github.com/Dale1996-code/corolla-fix-helper/pull/95)
- [PR #94: Update the default OpenAI answer model to the pinned GPT-5.5 snapshot](https://github.com/Dale1996-code/corolla-fix-helper/pull/94)
- [PR #93: AI/RAG grounding, verified evidence contract, safety hardening, and model compatibility](https://github.com/Dale1996-code/corolla-fix-helper/pull/93)

## Week of 2026-07-20

### Highlights

- Made the app fully usable from an iPhone: an installable PWA (manifest, wrench icon, launch screens), a safe offline fallback page that never intercepts `/api` and caches nothing dynamic, and a phone-ready startup banner that prints LAN/Tailscale/HTTPS install URLs. See [docs/mobile-access.md](docs/mobile-access.md). See [PR #83](https://github.com/Dale1996-code/corolla-fix-helper/pull/83).
- Worked through `corolla-fix-helper-audit-MASTER.md` in stages: cache invalidation on document delete/edit plus dependency/security hardening (multer bump, upload field caps, baseline security headers, `PRAGMA busy_timeout`) in Stage 1 & 2 ([PR #84](https://github.com/Dale1996-code/corolla-fix-helper/pull/84)); loopback-by-default binding (`NETWORK_MODE` opt-in) and AI accidental-spend guards — the shared rate limiter, a daily call ceiling, output-token caps, and a stream idle timeout — in Stage 3 safety ([PR #85](https://github.com/Dale1996-code/corolla-fix-helper/pull/85)); an ~12.5x smaller `GET /api/documents`/search payload by dropping the unused `extractedText` field in Stage 3 perf ([PR #86](https://github.com/Dale1996-code/corolla-fix-helper/pull/86)); checklist UTC-timestamp/ordering fixes, a working search "Oldest" sort, and keyboard/screen-reader-accessible checklist rows in Stage 3 client ([PR #87](https://github.com/Dale1996-code/corolla-fix-helper/pull/87)); and a new index-only migration `003_link_and_sort_indexes` covering document/link/checklist sort queries in Stage 3 indexes ([PR #89](https://github.com/Dale1996-code/corolla-fix-helper/pull/89)).
- Committed a curated set of offline/PWA phone-access fixes (service worker `/api` bypass, startup-banner refinements, new tests) that had been left uncommitted by a paused scheduled task. See [PR #88](https://github.com/Dale1996-code/corolla-fix-helper/pull/88).
- Re-applied two `AGENTS.md` corrections — the AI rate limiter is one shared 20/min window, and the folder importer dedups by MD5 only — after PR #88's merge order had reverted them. See [PR #90](https://github.com/Dale1996-code/corolla-fix-helper/pull/90).
- Frontend accessibility and consistency pass: converted clickable `<div>` list rows to real `<button>`s for keyboard/screen-reader navigation, fixed low-contrast text and a hidden `<h1>`, added `role="alert"`/`role="status"` banners across 57 previously-silent messages, and de-duplicated shared form/section components. See [PR #91](https://github.com/Dale1996-code/corolla-fix-helper/pull/91).
- Ran a documentation audit against the codebase and fixed the drift it confirmed, including migration `003_link_and_sort_indexes` missing from `DATA_MODEL.md`. See [PR #92](https://github.com/Dale1996-code/corolla-fix-helper/pull/92).

### Key PR Links

- [PR #92: docs: sync documentation with codebase through PR #91](https://github.com/Dale1996-code/corolla-fix-helper/pull/92)
- [PR #91: Fix frontend accessibility, contrast, and duplication issues](https://github.com/Dale1996-code/corolla-fix-helper/pull/91)
- [PR #90: docs(AGENTS): re-apply shared-limiter + MD5-only import corrections](https://github.com/Dale1996-code/corolla-fix-helper/pull/90)
- [PR #89: Stage 3 indexes: reverse-link + sort indexes, migration 003 (#18)](https://github.com/Dale1996-code/corolla-fix-helper/pull/89)
- [PR #88: Offline/PWA phone-access hardening (from paused Codex scheduled task)](https://github.com/Dale1996-code/corolla-fix-helper/pull/88)
- [PR #87: Stage 3 client: checklist UTC/ordering (#10), search Oldest+race (#11), checklist a11y (#12)](https://github.com/Dale1996-code/corolla-fix-helper/pull/87)
- [PR #86: Stage 3 perf: slim document list/search DTOs (#4)](https://github.com/Dale1996-code/corolla-fix-helper/pull/86)
- [PR #85: Stage 3 safety: loopback-default binding (#3) + AI accidental-spend guards (#5)](https://github.com/Dale1996-code/corolla-fix-helper/pull/85)
- [PR #84: Audit fixes: Stages 1 & 2 (findings #1, #2, #7, #8, #13–#17, #19–#22)](https://github.com/Dale1996-code/corolla-fix-helper/pull/84)
- [PR #83: iPhone access: installable PWA, phone-ready startup URLs, mobile polish](https://github.com/Dale1996-code/corolla-fix-helper/pull/83)

## Week of 2026-07-06

### Highlights

- Followed up Repair Checklists v1 with smoke-test coverage, API docs, and README pointers so the new local checklist flow is covered by the production smoke check. See [PR #73](https://github.com/Dale1996-code/corolla-fix-helper/pull/73).
- Consolidated server internals by adding shared vehicle, HTTP parsing, and row-mapper helpers, then thinning the symptoms, procedures, notes, and documents routes into service modules with focused service tests. See [PR #72](https://github.com/Dale1996-code/corolla-fix-helper/pull/72), [PR #75](https://github.com/Dale1996-code/corolla-fix-helper/pull/75), [PR #78](https://github.com/Dale1996-code/corolla-fix-helper/pull/78), [PR #79](https://github.com/Dale1996-code/corolla-fix-helper/pull/79), [PR #80](https://github.com/Dale1996-code/corolla-fix-helper/pull/80), and [PR #81](https://github.com/Dale1996-code/corolla-fix-helper/pull/81).
- Improved Ask answer quality and dev visibility by clarifying the beginner-safe AI prompt, adding env-gated `ASK_DEBUG_METRICS`, expanding answer-quality cases, and documenting the RAG iteration log. See [PR #76](https://github.com/Dale1996-code/corolla-fix-helper/pull/76).
- Fixed `sanitizeFilename` so filenames with uppercase extensions no longer get doubled extensions, with characterization and regression coverage. See [PR #74](https://github.com/Dale1996-code/corolla-fix-helper/pull/74).
- Refreshed `CLAUDE.md` with current image-attachment docs and expanded repo pointers. See [PR #71](https://github.com/Dale1996-code/corolla-fix-helper/pull/71).
- Synced documentation and agent guidance through PR #81, restored CHANGELOG entries that had gone missing for PRs #63 and #65–#68, and aligned the QA checklist's sidebar order with the live navigation. See [PR #82](https://github.com/Dale1996-code/corolla-fix-helper/pull/82).

### Key PR Links

- [PR #82: Sync documentation through PR 81](https://github.com/Dale1996-code/corolla-fix-helper/pull/82)
- [PR #81: Consolidate row mappers into shared cores](https://github.com/Dale1996-code/corolla-fix-helper/pull/81)
- [PR #80: Slim documents route into documentService](https://github.com/Dale1996-code/corolla-fix-helper/pull/80)
- [PR #79: Extract noteService from notes route](https://github.com/Dale1996-code/corolla-fix-helper/pull/79)
- [PR #78: Extract procedureService from procedures route](https://github.com/Dale1996-code/corolla-fix-helper/pull/78)
- [PR #76: Improve Ask answer quality and debug visibility](https://github.com/Dale1996-code/corolla-fix-helper/pull/76)
- [PR #75: Extract symptomService from symptoms route](https://github.com/Dale1996-code/corolla-fix-helper/pull/75)
- [PR #74: Fix uppercase filename extension sanitizing](https://github.com/Dale1996-code/corolla-fix-helper/pull/74)
- [PR #73: Add Repair Checklists smoke coverage and docs](https://github.com/Dale1996-code/corolla-fix-helper/pull/73)
- [PR #72: Consolidate server helpers and shared lookups](https://github.com/Dale1996-code/corolla-fix-helper/pull/72)
- [PR #71: Refresh CLAUDE.md repo guidance](https://github.com/Dale1996-code/corolla-fix-helper/pull/71)

## Week of 2026-06-29

### Highlights

- Added Repair Checklists v1 as an additive local checklist feature with checklist status, ordered check-off items, API routes, a React page, navigation updates, schema migration support, and server/client tests. See [PR #70](https://github.com/Dale1996-code/corolla-fix-helper/pull/70).
- Expanded attachment-route typecheck coverage after the image-attachments review pass. See [PR #69](https://github.com/Dale1996-code/corolla-fix-helper/pull/69).
- Hardened the production smoke test so it cleans up its temporary workspace and shuts down cleanly on failure. See [PR #68](https://github.com/Dale1996-code/corolla-fix-helper/pull/68).
- Refreshed the beginner-facing documentation for typecheck scope, Docker OCR, the Ask AI rename, and the smoke test. See [PR #67](https://github.com/Dale1996-code/corolla-fix-helper/pull/67).
- Added the production smoke test, expanded typecheck coverage to the whole `server/src` tree, and installed Poppler and Tesseract in the Docker runtime image. See [PR #66](https://github.com/Dale1996-code/corolla-fix-helper/pull/66).

### Key PR Links

- [PR #70: Add Repair Checklists v1](https://github.com/Dale1996-code/corolla-fix-helper/pull/70)
- [PR #69: Add attachments route test to typecheck coverage](https://github.com/Dale1996-code/corolla-fix-helper/pull/69)
- [PR #68: Harden smoke test cleanup and shutdown](https://github.com/Dale1996-code/corolla-fix-helper/pull/68)
- [PR #67: Beginner-friendly documentation refresh](https://github.com/Dale1996-code/corolla-fix-helper/pull/67)
- [PR #66: Production smoke test, broader typecheck, Docker OCR tools](https://github.com/Dale1996-code/corolla-fix-helper/pull/66)

## Week of 2026-06-22

### Highlights

- Implemented the roadmap P0/P1 fixes and P2 docs/pagination pass, including opt-in demo seeding, shared request limiting for AI routes, transactional guardrails, and refreshed docs/checklists. See [PR #60](https://github.com/Dale1996-code/corolla-fix-helper/pull/60).
- Completed the roadmap P2/P3 cleanup and optional Documents UX work by extracting shared list/result components, adding schema migration version tracking, streaming backup downloads, showing embedding-pending state, adding Documents pagination UI, and removing generated eval/benchmark artifacts from tracking. See [PR #61](https://github.com/Dale1996-code/corolla-fix-helper/pull/61).
- Rebranded the Search feature to **Ask AI**, added a DaleTech brand mark to the app header, and expanded `CLAUDE.md` with repo conventions and gotchas. See [PR #62](https://github.com/Dale1996-code/corolla-fix-helper/pull/62).
- Added regression tests that lock in empty-by-default seeding and demo sample-file integrity. See [PR #63](https://github.com/Dale1996-code/corolla-fix-helper/pull/63).
- Fixed an intermittent failure in the symptom/procedure link tests by resetting link-panel state with a `key` prop instead of a mount effect. See [PR #64](https://github.com/Dale1996-code/corolla-fix-helper/pull/64).
- Refreshed the changelog and agent notes. See [PR #65](https://github.com/Dale1996-code/corolla-fix-helper/pull/65).

### Key PR Links

- [PR #65: Refresh changelog and agent notes](https://github.com/Dale1996-code/corolla-fix-helper/pull/65)
- [PR #64: Fix flaky symptom/procedure link tests](https://github.com/Dale1996-code/corolla-fix-helper/pull/64)
- [PR #63: Lock in empty-by-default seeding with regression tests](https://github.com/Dale1996-code/corolla-fix-helper/pull/63)
- [PR #62: Rebrand Search to "Ask AI" and add DaleTech brand](https://github.com/Dale1996-code/corolla-fix-helper/pull/62)
- [PR #61: Complete roadmap P2/P3 + optional Documents UX](https://github.com/Dale1996-code/corolla-fix-helper/pull/61)
- [PR #60: Roadmap P0/P1 fixes plus P2 docs and pagination](https://github.com/Dale1996-code/corolla-fix-helper/pull/60)

## Week of 2026-06-15

### Highlights

- Added bidirectional symptom-procedure links and AI-assisted procedure suggestions, including API routes, services, UI coverage, docs, and tests. See [PR #56](https://github.com/Dale1996-code/corolla-fix-helper/pull/56).
- Fixed backup snapshots so WAL-only committed SQLite rows are included in backup exports and the backup drill path. See [PR #57](https://github.com/Dale1996-code/corolla-fix-helper/pull/57).
- Added an optional LLM reranker for Ask retrieval and expanded retrieval and answer-quality eval tooling. See [PR #58](https://github.com/Dale1996-code/corolla-fix-helper/pull/58).
- Consolidated planning docs on the 6/20 roadmap and archived superseded planning files. See [PR #59](https://github.com/Dale1996-code/corolla-fix-helper/pull/59).
- Hardened Repair Planner and OCR behavior by handling tool failures, awaiting asynchronous document retrieval, avoiding immediate request aborts, and skipping remaining OCR work when required local tools are missing. See [PR #46](https://github.com/Dale1996-code/corolla-fix-helper/pull/46) and [PR #48](https://github.com/Dale1996-code/corolla-fix-helper/pull/48).
- Reduced duplicated client and server helpers, expanded lint and typecheck coverage, centralized document cleanup, and isolated test databases that could lock each other in CI. See [PR #47](https://github.com/Dale1996-code/corolla-fix-helper/pull/47) and [PR #54](https://github.com/Dale1996-code/corolla-fix-helper/pull/54).
- Added backup restore support, a safe restore guide, and an end-to-end backup drill, then made backup exports select the correct native `tar` executable on Windows. See [PR #50](https://github.com/Dale1996-code/corolla-fix-helper/pull/50) and [PR #55](https://github.com/Dale1996-code/corolla-fix-helper/pull/55).
- Refreshed the app shell and Documents page with an editorial layout, updated navigation, responsive mobile behavior, and bundled fonts. Evidence: commits `7825d33` and `63d8673`.
- Added saved JPEG, PNG, and WebP attachments for symptoms, procedures, and notes, including attachment cleanup and backup coverage. See [PR #51](https://github.com/Dale1996-code/corolla-fix-helper/pull/51).
- Extended Ask so a question can optionally include one saved image attachment while document retrieval remains grounded in the text question and uploaded PDFs. See [PR #53](https://github.com/Dale1996-code/corolla-fix-helper/pull/53).

### Key PR Links

- [PR #59: Consolidate docs on the 6/20 roadmap](https://github.com/Dale1996-code/corolla-fix-helper/pull/59)
- [PR #58: Add optional LLM reranker and expand retrieval/answer evals](https://github.com/Dale1996-code/corolla-fix-helper/pull/58)
- [PR #57: Fix WAL-safe backup snapshots](https://github.com/Dale1996-code/corolla-fix-helper/pull/57)
- [PR #56: Add symptom-procedure links and AI procedure suggestions](https://github.com/Dale1996-code/corolla-fix-helper/pull/56)
- [PR #55: Use the Windows-safe tar helper for backup exports](https://github.com/Dale1996-code/corolla-fix-helper/pull/55)
- [PR #54: Isolate the answer-quality test database](https://github.com/Dale1996-code/corolla-fix-helper/pull/54)
- [PR #53: Add optional saved-image Vision Q&A](https://github.com/Dale1996-code/corolla-fix-helper/pull/53)
- [PR #51: Add image attachments for symptoms, procedures, and notes](https://github.com/Dale1996-code/corolla-fix-helper/pull/51)
- [PR #50: Add backup restore support, guide, and drill](https://github.com/Dale1996-code/corolla-fix-helper/pull/50)
- [PR #48: Fix immediate Repair Planner request aborts](https://github.com/Dale1996-code/corolla-fix-helper/pull/48)
- [PR #47: Reduce duplication and expand check coverage](https://github.com/Dale1996-code/corolla-fix-helper/pull/47)
- [PR #46: Harden Repair Planner tools and OCR handling](https://github.com/Dale1996-code/corolla-fix-helper/pull/46)

## Week of 2026-06-08

### Highlights

- Added a resumable PDF folder importer with tests, local-development docs, data-model notes, and QA checklist coverage. See [PR #31](https://github.com/Dale1996-code/corolla-fix-helper/pull/31).
- Built the grounded Ask repair chatbot flow on top of uploaded PDF chunks, including embedding storage, hybrid keyword+embedding retrieval, answer generation, retrieval eval scripts, backfill support, updated Search page behavior, and expanded server/client tests. See [PR #32](https://github.com/Dale1996-code/corolla-fix-helper/pull/32).
- Added Ask chatbot usage and citation-trust guidance to the Windows getting-started guide. See [PR #33](https://github.com/Dale1996-code/corolla-fix-helper/pull/33).
- Tightened cleanup and safety behavior by removing dead UI code, guarding favorite double-clicks, rolling back orphaned upload rows, and broadening lint coverage. See [PR #34](https://github.com/Dale1996-code/corolla-fix-helper/pull/34).
- Added an answer-quality evaluation harness for the Ask chatbot, including eval cases, scoring code, a runner script, documentation, and tests. See [PR #35](https://github.com/Dale1996-code/corolla-fix-helper/pull/35).
- Hardened local environment handling by fixing single-line `.env` corruption, improving the term-match guard, adding `CLAUDE.md`, excluding nested `.env` files from Docker context, refreshing client audit fixes, upgrading `concurrently`, and declaring the client Node 24 engine requirement. See [PR #36](https://github.com/Dale1996-code/corolla-fix-helper/pull/36), [PR #37](https://github.com/Dale1996-code/corolla-fix-helper/pull/37), and [PR #38](https://github.com/Dale1996-code/corolla-fix-helper/pull/38).

### Key PR Links

- [PR #38: Dependency, Docker ignore, and Node engine cleanup](https://github.com/Dale1996-code/corolla-fix-helper/pull/38)
- [PR #37: Add CLAUDE.md repo guidance](https://github.com/Dale1996-code/corolla-fix-helper/pull/37)
- [PR #36: Harden `.env` handling and term matching](https://github.com/Dale1996-code/corolla-fix-helper/pull/36)
- [PR #35: Ask chatbot answer-quality eval harness](https://github.com/Dale1996-code/corolla-fix-helper/pull/35)
- [PR #34: Cleanup audit fixes](https://github.com/Dale1996-code/corolla-fix-helper/pull/34)
- [PR #33: Ask chatbot usage docs](https://github.com/Dale1996-code/corolla-fix-helper/pull/33)
- [PR #32: Grounded Ask repair chatbot](https://github.com/Dale1996-code/corolla-fix-helper/pull/32)
- [PR #31: Resumable PDF folder importer](https://github.com/Dale1996-code/corolla-fix-helper/pull/31)

## Week of 2026-06-01

### Highlights

- Added the "Repair Planner" streaming agent on the `claude/launch-desk-agent-MLUNe` branch. A `POST /api/repair-plan` Server-Sent-Events route runs a tool-calling loop (extract tasks, search uploaded PDFs, check readiness against a rubric, build an owner checklist, draft handoff copy) and streams tool progress and model text deltas to a new Repair Planner page. Built in the repo's existing raw-`fetch` Responses API + dependency-injection style, with server and client tests (including an end-to-end SSE test) and `docs/repair-planner.md`.

### Key PR Links

- [PR #30: Repair Planner streaming agent](https://github.com/Dale1996-code/corolla-fix-helper/pull/30)
- [PR #29: Repo docs verification and changelog/archive link fixes](https://github.com/Dale1996-code/corolla-fix-helper/pull/29)

## Week of 2026-05-25

### Highlights

- Added the backend "Ask your documents" RAG pipeline on the `ai-rag-backend-goal` branch. This includes `POST /api/ask`, `document_chunks`, page-aware PDF chunking, idempotent chunk backfill, keyword retrieval, isolated OpenAI answer generation, citation handling, and server tests for the Goal A cases. Evidence: commit `11bf787`.
- Added the AI RAG implementation plan (now archived at `docs/archive/AI_RAG_PLAN.md`), including the scoped backend-first Goal A path and later frontend Goal B notes. See [PR #22](https://github.com/Dale1996-code/corolla-fix-helper/pull/22).
- Refreshed the project-state documentation and added GCE demo deployment guidance. See [PR #21](https://github.com/Dale1996-code/corolla-fix-helper/pull/21).
- Refreshed the project-state doc (now archived at `docs/archive/project-state-2026-05-01.md`) with a truth pass against the current checkout. See [PR #20](https://github.com/Dale1996-code/corolla-fix-helper/pull/20).
- Cleaned up project docs by renaming the project brief file and removing the old `PRD.md` from `main`. Evidence: commits `366b5c0` and `c13c38c`.

### Key PR Links

- [PR #22: AI RAG plan](https://github.com/Dale1996-code/corolla-fix-helper/pull/22)
- [PR #21: Goal docs and deployment notes](https://github.com/Dale1996-code/corolla-fix-helper/pull/21)
- [PR #20: Project-state doc update](https://github.com/Dale1996-code/corolla-fix-helper/pull/20)
