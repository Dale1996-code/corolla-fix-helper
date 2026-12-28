# Roadmap — Corolla Fix Helper

> **This is the current roadmap.** It is the only forward plan for this project.
> Anything else that looks like a roadmap lives in [`docs/archive/`](archive/) and is history, not a plan.
>
> - **Covers:** August 2026 → August 2027
> - **Last reconciled:** 26 December 2026, against `main` at `8d1ae28` (PR #217), every merged PR
>   since `cf6acf6` (#188–#217), and the one open PR, #210; **N4-CC** updated the same day by
>   PR #219 and **PL-2** by PR #220. Section 0 is the plan of record;
>   sections 1–8 are the detail and history behind it.
> - **Supersedes:** [`docs/archive/roadmap-v1.md`](archive/roadmap-v1.md) and the strategy review in [`docs/archive/strategy-review-2026-08.pdf`](archive/strategy-review-2026-08.pdf)

**Naming rule so this never gets confusing again:** the current roadmap is always this
file, `docs/roadmap.md`, with no date in the filename. A roadmap file *with* a date in its
name is a historical snapshot and lives in `docs/archive/`.

**How to keep it current:** when an item's status changes, update section 0 first (status
table, register, sequence), then the item's record in section 4, then `CHANGELOG.md`. A
roadmap refresh names the `main` revision it was checked against.

---

## 0. Plan of record (reconciled 26 December 2026)

### 0.1 What "done" means here

A merged pull request, or a green test run, is not "done". Each change is tracked on five
separate levels, and an item is **Done** only when every level that applies to it is reached:

| Level | Means | Evidence that counts |
| --- | --- | --- |
| **Built** | Merged into `main` | The merge commit on `main`. An open or approved PR is not this |
| **Tested** | Automated checks pass on `main` | CI on the merge commit, plus the named tests that pin the behavior |
| **Checked on real data** | A measurement or hand check on a `VACUUM INTO` copy of the owner's library, or a paid eval the owner approved | The measurement written down (iteration log, baseline log, or the item's record), with the revision it ran on |
| **Applied to the live library** | Only for work that acts on data (migrations, backfills, archive operations, a first real backup): done on `server/data` itself | A read-only check of the live library (`--dry-run`, `--log`, or a `readOnly` query), dated |
| **Running** | The owner's running server is on a revision that contains the change | The owner's confirmation. The repository cannot see this |

The app is local-only, so "deployment" means **Running**. Google Cloud deployment is deferred (0.6).

### 0.2 Facts confirmed for this reconciliation

**Confirmed in the repository at `8d1ae28` (2026-12-26):**

- 27 PRs from #188 to #217 are merged into `main`, the last four on 2026-12-25: #215 (N4-U9), #212 (development principles), #216 (PL-1), and #217 (PL-3). #191 merged into its base branch, not `main`, and its work reached `main` through #193. #210 is the only open PR.
- CI passed on `main` for all four of those merges. The last full local gate is the one #217 reports: server 2,934 pass, **0 fail**, 33 `todo`, 2 skipped; client 553 pass; build and smoke pass. It was not re-run for this reconciliation, and `backup:drill` last ran locally on 2026-12-11 (passed); CI runs it on every PR.
- The answer-eval suite has **47 cases, 14 of them verified** (`VERIFIED_IDS` in `server/test/answerQualityCases.test.js`).
- `RERANK_ENABLED` and `ASK_EVIDENCE_CONTRACT` are both still in the code (N6 not started). No browser view of document health exists (N8 slice 1 only). No bulk re-chunk/re-embed command exists (M3 not started). No test pinned compound claims (N4-CC) at that commit; PR #219 adds them.
- Symptom sentences becoming tasks (PL-2) was pinned at that commit by the five `F3-phantom-task` rows in `server/test/plannerL0Pins.test.js`; PR #220 makes them ordinary tests. Four kinds of planner task-subject row stay `todo` by owner decision: reversed wording, synonyms, heading punctuation, and tool/part requirements (`server/test/repairPlanEvidenceContract.test.js`).

**Confirmed by read-only checks of the live library** (its database file is byte-identical on 2026-12-11 and 2026-12-26, so the earlier checks still hold):

- **A verified backup of the live library exists**, made 2026-12-11 in the #214 format. Re-tested 2026-12-26 on scratch copies: the app's own test restore passed on its 1,445 files, all 23 database tables hold the same rows as the live library, and all 1,444 uploaded files match.
- **The app does not show that backup as verified.** `backup-status.json` keeps one record, and a Settings download 39 seconds later replaced it, so Settings → Last backup reads `unknown`.
- **A copy of the backup off the owner's computer is not confirmed.**
- **The N5 scope backfill has not been applied.** `npm run backfill:applicability -- --dry-run` (2026-12-11) reports 0 of 20,447 chunks tagged at `scope-v1` and 20,447 chunks in 1,430 documents to tag.
- **N10 Stages 1 and 2 are applied, and nothing else:** 1,121 documents active, 322 archived. `npm run library:archive -- --log` lists 138 in `track3-duplicates` (operation `op-20261202T075503Z-316fd778`) and 184 in `track1-other-variant` (operation `op-20261202T081512Z-1b706b68`), with no restores.
- **Variant details are not saved.** The vehicle row's `engine_code`, `build_plant`, `transmission_code`, `has_vsc`, and `has_smart_key` are all empty.
- **The owner's checkout is two merges behind `main`** (at `0d107ac`, so without #216 and #217), and the app was not running when checked on 2026-12-26.

**Recorded in the repository by an earlier session, not re-checked here:** the Stage 2 checks listed under N10, #214's validation on an isolated copy, the N4-U9, PL-1, and PL-3 measurements, and every other measurement in the iteration and baseline logs.

**Session notes only (not facts):** an N5 `scope-v3` design proposal, with owner approval "in principle" of its policy decisions D1–D4, prepared for an independent Codex review (a local handoff folder outside the repository, dated 2026-11-29). It may not be used as evidence of completion.

### 0.3 Status of the items still in motion

| Item | Built | Tested | Checked on real data | Live library | Running |
| --- | --- | --- | --- | --- | --- |
| N4-U9 (unplaceable unit columns) | Yes (#215) | Yes | Offline on a copy; the repeated-header reading as shipped was not re-run on it, and no paid eval | n/a | In the owner's checkout; app not running |
| PL-1 (facts verified ≠ procedure complete) | Yes (#216) | Yes | Pilot capture replayed offline; no live model run | n/a | **No**, checkout is behind |
| PL-3 (a figure must match its task) | Yes (#217) | Yes | Offline on a copy, and the pilot replayed; no live model run | n/a | **No**, checkout is behind |
| N10 soft archive, Stages 1–2 | Yes (#211) | Yes | Yes (recorded under N10) | **Yes**, confirmed 2026-12-26 | In the owner's checkout; app not running |
| Backup/restore rewrite and PDF download fix (#214) | Yes | Yes | On an isolated copy (recorded) | **Yes**, backup re-tested 2026-12-26 | In the owner's checkout; app not running |
| N5 P0 Variant details | Yes (#156) | Yes | n/a | **Not filled in** | In the owner's checkout; app not running |
| N5 P2 stored scope | Yes (#182) | Yes | Yes (copy, 20,447/20,447) | **No**, 0 tagged | In the owner's checkout; app not running |
| N5 P3 Ask applicability | **No**: PR #210 open, conflicting, merge blockers open | On its branch only | Offline on a copy (PR) | — | — |
| PL-2 (symptoms as suggested actions) | PR #220 | With #220 | Offline, and the pilot replayed; no live model run | n/a | **No** |
| N9 planner baseline | Tooling yes (#175–#199) | Yes | Pilot only (one S1 run) | n/a | n/a |

### 0.4 Outstanding work register

Priority: **P0** safety-critical verification defects and data integrity; **P1** document
applicability, library integrity, and retrieval accuracy; **P2** evaluation coverage, measurable
reliability, and performance; **P3** usability and maintainability; **P4** optional features and
future expansion. "Paid" means a provider call that needs the owner's approval in the session.

| ID | Item | Pri | Safety impact | User impact | Depends on | Status |
| --- | --- | --- | --- | --- | --- | --- |
| N4-CC | Verify compound claims one specification at a time | P0 | High: a second specification rides through on the numeric check alone | A few correct multi-spec claims split or refused | None. Land it before #210 is rebased (same module) | **Done** (PR #219): every part given a figure is checked |
| PL-2 | Planner: symptom-inferred tasks become suggested diagnostic actions | P1 | Medium: they currently become tasks, some safety-critical | Plans stop inventing repair requirements | None (PL-1 is merged) | **Done** (PR #220): kept apart from the repairs, with hazards and difficulty still counted |
| N5-P3 | Ask refuses another engine's figure | P1 | High: other-engine figures verify today (partly reduced by the Track 1 archive) | Engine-scoped specs refused until 2ZR-FE is saved | Codex `scope-v3` design review; N4-CC lands first; OPS-2 | PR #210 open: conflicts in four files, four merge blockers |
| OPS-2 | Save the 2ZR-FE engine code (and known variant details) in Settings | P1 | Without it, #210 refuses every engine-scoped spec (1,346 on the copy) | Settings edit by the owner | Needed the moment N5-P3 merges | Not done |
| N5-BF | Apply the scope backfill to the live library at the tagger version that ships | P1 | Without it, the verifier reads each chunk's own text only | None visible | N5-P3 merged (its version replaces `scope-v1`); a current backup | Not applied |
| N5-P4..P6 | Retrieval/prompt/UI, other axes, planner parity | P1 | Medium | Answers name their variant | N5-P3; N10-T | Not started |
| N10-T | Archive Tracks 2 (35, review first), 5 (59), 4 (8); decide document #1 | P1 | Fewer wrong-variant sources in every search | A cleaner library | One approval per track; a current backup | Ready; waiting for approval |
| N8-2 | Document health: page-level low-text and table flags, overprint warning | P1 | Makes "why didn't Ask find it" answerable | Maintenance insight | None | Slice 1 done |
| EV-1 | New Ask baselines on the cleaned library (`eval:answers`) | P2 | Measures whether P0/P1 changes hold | None | N4-CC, N10-T; paid | Not done |
| N1 | Verified cases for disagreeing sections, OCR-noisy pages, follow-ups | P2 | Makes later changes judgeable | None | None (cases from rendered pages) | 14 of 47 verified |
| N6-R | Measure the reranker, then keep or delete it | P2 | None | Possible accuracy gain | EV-1 (same cleaned-library baseline); paid | Not measured |
| N9-6a | Planner baseline, S1, S2, S8 × 3 | P2 | Measures planner reliability | None | PL-2, N10-T, N5-P3 decision; paid | **Deferred by owner decision** |
| PERF-1 | Response-time and import-throughput budgets (absorbs audit Stage 8) | P2 | None | Catches slowdowns | A measured baseline on the owner's hardware | Not started |
| M3 | Bulk re-chunk/re-embed path with progress and resume | P2 | None directly | Enables M2 and N8 re-extraction | None | Not started |
| M2 | Remaining retrieval tuning, one measured change at a time | P2 | Accuracy | Better answers | N1, EV-1, M3 (for chunk changes) | Diversity done; rest not started |
| CIT-1 | Citations show readable title, original filename, and page | P3 | Strengthens the evidence trail | Easier to find the source page | None | Not done (title, filename only as a fallback) |
| N6-L | Delete the legacy Ask path (`ASK_EVIDENCE_CONTRACT=false`) | P3 | Removes the one path that presents unverified prose as the answer | None (the owner's `.env` sets it `true`) | None | Not started |
| N8-3 | Document health in the browser | P3 | None | Visible maintenance view | N8-2 | Not started |
| M1 | Mobile repair mode | P3 | Safety warning stays on screen | High at the car | None (the plan status it shows is settled, PL-1) | Not started |
| L1 | Manual trouble-code field and search | P4 | None | Findable codes | None | Not started; manual entry only |
| L2 | Image assistance, as observation only | P4 | Must not become a spec source | Part ID help | None | Not started |

**Closed since the 11 December reconciliation:**

| ID | Item | Closed by | Evidence, and what it leaves |
| --- | --- | --- | --- |
| OPS-1 | First verified backup of the live library with the #214 code | Backup of 2026-12-11, re-tested 2026-12-26 | Section 0.2. The app's own record of it was replaced by a Settings download, so the evidence is the re-test, not `backup-status.json`. Leaves an off-computer copy to make (R6) |
| N4-U9 | Fail closed on table rows whose unit column cannot be placed | #215 | Of 334 table claims newly refused on a library copy, 259 were wrong and 75 correct; 26 of the 75 are recovered by reading a repeated header. The verified eval set is re-checked at EV-1 |
| PL-1 | Planner: separate "facts verified" from "procedure complete" | #216 | `verified` is now `facts_verified`, completeness is always reported `not_confirmed`, and no plan reaches `ready` (record under N9). Leaves the owner-confirmation question in 0.8 |
| PL-3 | Planner: a figure must match its task under every statement kind | #217 | 7 of 15 task-subject `todo` rows closed; the rest stay open by owner decision (record under N9) |
| DOC-1 | Mark the Google Cloud guide dormant | This reconciliation (docs only) | The notice at the top of `docs/gcp-deployment.md` |

#### Acceptance criteria and the evidence to mark each item done

- **N4-CC.** A claim that states two or more specifications is accepted only if each one passes every check on its own (number, unit, subject, row, condition); otherwise the claim is refused or split, never shown as verified as a whole. *Evidence:* `todo`-first oracle rows covering two-spec claims with one wrong subject, one wrong figure, and both correct; `eval:replay` on the newest capture; no change to single-spec verdicts in the oracle. **Done in PR #219** as "check every named part" (owner decision, 2026-12-26); a wrong part or figure refuses the whole claim. Two parts correctly paired with two rows are refused, not split. *Remaining limits, pinned as `todo`:* a second part with no figure of its own, and one part stated twice with its condition dropped the second time.
- **PL-2.** A task derived from a symptom or context sentence is labelled a suggested diagnostic action. It never counts as a confirmed repair requirement, and never blocks or raises readiness as one. *Evidence:* the five `F3-phantom-task` rows (spec D7) pass; the five measured briefs replayed. **Done in PR #220**; by owner amendment (2026-12-26) a suggestion's hazard and difficulty still count in readiness as a task's do. *Accepted limit, pinned as `todo`:* the tools and parts a suggested job would need are not looked up.
- **N5-P3.** The four Codex merge blockers and five design-doc residual risks are each fixed or ruled by the owner in writing; the branch is rebased onto `main` with no conflicts; the owner either accepts enforcing directly (#210 replaced the shadow phase with an offline measurement) or a shadow step runs first; OPS-2 is done before or with the merge. *Evidence:* the `N5-AP-*` oracle rows green, a free offline measurement on a library copy, the verified eval set still 14/14 at the next approved `eval:answers`, and the PR merged.
- **N5-BF.** Run with the app stopped, after a backup made since the last library change, at the tagger version on `main`. *Evidence:* a read-only dry run afterwards reporting 0 chunks to tag, with embeddings unchanged.
- **N10-T.** Each track is reviewed and approved on its own, archived with the command, and checked read-only afterwards (archive log, active counts, integrity check, protected documents still active). Document #1 is decided. *Evidence:* the operation id and Undo command recorded under N10.
- **N8-2.** The report lists page-level low-text and table-like pages and the overprint warning, read-only, against a library copy. *Evidence:* report counts recorded, tests on invented text.
- **EV-1.** One approved `eval:answers` run on the cleaned library after N4-CC. It is also the first live-model check of N4-U9. *Evidence:* the revision, configuration, and result in the iteration log; verified set 14/14.
- **N1.** Each named failure class has at least one verified case whose expectation was confirmed on rendered pages. *Evidence:* `VERIFIED_IDS` and each case's confirmation note.
- **N6-R.** One approved `eval:rerank` A/B on the cleaned library. Keep the reranker only if it measurably improves the verified results; otherwise delete it with its config and tests. *Evidence:* the A/B result in the iteration log and the follow-up PR.
- **N9-6a.** Runs only after its dependencies, with its own approval naming scenarios, repeats, `--max-runs`, and `--max-provider-requests`. *Evidence:* the baseline log entry.
- **PERF-1.** Budgets set from a measured baseline on the owner's hardware, run outside CI. *Evidence:* the measurement and the chosen thresholds recorded.
- **M3.** A resumable bulk rebuild of chunks and embeddings, dry run by default, journalled like `recover:zero-chunks`. *Evidence:* tests, and a run on a copy with embeddings verified.
- **CIT-1.** Every citation shows the document title, the original filename, and the page, falling back clearly when one is missing. *Evidence:* client tests, and a screenshot from the owner's library.
- **N6-L.** The flag and the legacy path are gone, and the docs no longer describe them. *Evidence:* the PR and a full gate run.

### 0.5 Implementation sequence

Dependency-aware, highest risk first. Items on the same step can run in parallel only where noted.

1. **N4-CC** (Ask verifier, free and offline): done in PR #219. **PL-2** (planner, different files): done in PR #220.
2. **N5-P3 design review → revise #210.** The independent review of the `scope-v3` proposal, then rebase onto `main` once N4-CC has landed (to avoid resolving the verifier conflicts twice), fix the blockers, OPS-2, merge. Then **N5-BF** at the shipped tagger version.
3. **N10-T**, one approved track at a time. Nothing blocks it but approval, and it can overlap with steps 1 and 2.
4. **EV-1** (paid, approval), then **N6-R** (paid, approval) on the same cleaned library.
5. **N9-6a** (paid, approval), once PL-2, N10-T, and the N5-P3 decision are settled.
6. Then by priority: N8-2, N1, N5-P4..P6, M3 → M2, PERF-1, CIT-1, N6-L, N8-3, M1, and the P4 items.

*Before any live-library step* (N10-T, OPS-2, N5-BF): make a new backup if anything in the library
changed since the last one. *To use #216 and #217,* the owner's checkout needs an update, a client
build, and a start.

### 0.6 Owner decisions

Recorded 11 December 2026:

1. **Vehicle scope.** The app stays focused on the owner's 2009 Corolla (2ZR-FE). Multi-vehicle support is deferred. New work should not add single-vehicle shortcuts it does not need: keep `vehicle_id` foreign keys and keep every vehicle lookup in `vehicleService.js`.
2. **OBD-II.** A physical reader is deferred; manual trouble-code entry is enough. L1 stays the small version.
3. **Reranker.** Measure its contribution (N6-R) before recommending keeping or deleting it.
4. **Google Cloud.** Deferred until a demonstrated requirement exists; `docs/gcp-deployment.md` is marked dormant.
5. **N5 backfill.** Verify whether it was applied (done above: it was not). The live library is not changed without separate authorization.
6. **Compound claims.** The whole claim is verified only if every part it gives a figure to is named with that figure (N4-CC, done in PR #219).
7. **N4-U9.** Fail closed where a table row's attribution cannot be established reliably; measure the impact before choosing the permanent approach (settled by decision 12).
8. **Planner status.** Distinguish verified individual facts from a complete, actionable repair procedure (PL-1; detail in decision 13).
9. **Symptom-inferred tasks.** Treated as suggested diagnostic actions, not confirmed repair requirements (PL-2, done in PR #220; settles spec decision D7).
10. **Citations.** Show readable document titles, original filenames, and page references where available (CIT-1; carries audit decision D5).
11. **Baseline 6a.** Deferred until the library cleanup and the implementation changes above are complete.

Recorded 25 December 2026:

12. **N4-U9's permanent approach.** Rows that cannot be placed stay refused. The one layout read instead is a header repeating each of three or more units the same number of times.
13. **PL-1's design.** Rename `verified` to `facts_verified`, always report procedure completeness as not confirmed, and make `ready` unreachable. Completeness is never inferred. Settles planner-eval spec decision D6.
14. **PL-3's rule.** A figure must match its task under every statement kind, and a repair task's evidence must name its part. Refusing a neighbouring part's honest figure is an accepted cost. Reversed wording, synonyms, heading punctuation, and tool/part requirements stay open as `todo` rows.
15. **Development principles** (#212) are adopted in `AGENTS.md` and `CLAUDE.md`.

### 0.7 Risk register

| # | Risk | Severity | State | Mitigation / owner |
| --- | --- | --- | --- | --- |
| R1 | A torque in an unplaceable table row verifies under another column's unit (N4-U9) | Safety, high | **Closed** (#215) for multi-unit headers. Numbers printed before the header, and header units separated by words or commas, are judged as before | Re-check at EV-1 |
| R2 | The second specification in a compound claim is not checked against its own subject (N4-CC) | Safety, high | Closed by PR #219; two narrow limits stay pinned as `todo` | N4-CC |
| R3 | A plan reads `verified`/`ready` with most of its procedure missing (PL-1) | Safety, high | **Closed** (#216) | — |
| R4 | An off-task figure covers a planner task | Safety, high | **Closed** for figures with a unit (#217). Open: a figure filed as a tool or part requirement is not matched to its task (`todo` row, owner decision) | Not tried with a live model; N9-6a |
| R5 | Another engine's figure verifies in Ask | Safety, high | Open; reduced by the Track 1 archive (184 documents) | N5-P3 |
| R6 | The only confirmed backup may be on the same computer as the library | Data integrity | Reduced: a verified backup exists (0.2); an off-computer copy is not confirmed | Owner: copy it to another drive |
| R7 | Merging #210 with no engine code saved refuses every engine-scoped spec | Usability cliff | Open | OPS-2 with the merge |
| R8 | A backfill run now (`scope-v1`) would be superseded by #210's `scope-v2` (or a `scope-v3`) and ignored | Wasted live write | Open | Run N5-BF only after N5-P3 |
| R9 | #210 conflicts with `main` in `CLAUDE.md`, the iteration log, `aiAnswerService.js`, and `evidenceOracle.js`, and N4-CC (PR #219) also changes the verifier | Delivery | Open; grew from two files to four with #212 and #215 | Sequence step 2 |
| R10 | T4 defeat-gate boundaries: a defeat clause naming the system only by pronoun, defeat credited to someone else, and two over-refusals | Safety, medium | Accepted known boundary, no item | Owner decision needed to schedule (0.8) |
| R11 | Only 14 of 47 answer-eval cases are verified, so many changes cannot be judged | Reliability | Open | N1, EV-1 |
| R12 | #214's remaining check-then-act windows when other programs work in the backup folders | Data integrity, low | Documented in `docs/backup-restore.md` | Accept |
| R13 | Document #1's PDF never existed (old demo seed) | Data, low | Explained under N10 | Owner decision (0.8) |
| R14 | The changelog and roadmap drift between refreshes (23 merged PRs were missing from the changelog on 11 December) | Process | Fixed here | Update both with each status change (header rule) |
| R15 | The N4-U9, PL-1, and PL-3 rules were measured offline only, never with a live model, and the planner's instructions still describe PL-3's task match for `numeric_spec` only | Reliability | Open | EV-1 (Ask), N9-6a (planner) |
| R16 | The planner's safety flags follow the brief's wording, not the job: "Replace the front brake pads" gets no vehicle-lifting or wheel-retention warning, and "Replace the front engine mount" is rated beginner and not safety-critical | Safety, medium | Open, two `todo` rows (`F4-brake-lifting`, `F4-engine-mount` in `server/test/plannerL0Pins.test.js`), no item | Owner decision needed to schedule (0.8) |

### 0.8 Decisions still open

1. **The reranker**, keep or delete, after N6-R.
2. **N5-P3:** accept #210's direct enforcement (no shadow step), and the outcome of the `scope-v3` design review, including its open questions Q1–Q9.
3. **When to save variant details** (OPS-2) and **apply the backfill** (N5-BF). Both change live data and each needs its own authorization.
4. **N10:** approve Tracks 2, 5, and 4 one at a time, and decide whether to archive document #1.
5. **T4 boundaries (R10):** accept them as known, or schedule a fix.
6. **Missing planner safety warnings (R16):** schedule a fix, or accept them as known.
7. **Confirming a complete procedure (after PL-1):** whether to add a way for the owner to confirm completeness after reading the cited pages. Until then no plan reads Ready.
8. **Ten remote branches whose work is already on `main`:** delete or keep them. Seven belong to squash-merged PRs: `claude/document-soft-archive` (#211), `codex/development-principles` (#212), `docs/n10-stage1-defects` (#213), `claude/backup-restore-reliability` (#214), `claude/n4-u9-fail-closed-units-bf823f` (#215), `claude/pl1-planner-status` (#216), and `claude/eager-heyrovsky-49ee8f` (#217). Three are ancestors of `main`: `chore/security-deps-2026-11-28`, `claude/cool-germain-3ec966`, and `claude/n4-unit-column-alignment`.
9. **Paid runs**, each approved on its own: EV-1, N6-R, N9-6a.

### 0.9 Roadmap hygiene: what the reconciliations changed or flag

**26 December 2026:** closed OPS-1, N4-U9, PL-1, and PL-3; removed the decisions they and #212
settled from 0.8; recorded the 25 December decisions; corrected #210's conflict list, the
changelog-drift count in R14, and which test rows pin PL-2; added R15 and R16, the
second a pinned safety gap that had no roadmap entry.

**11 December 2026:**

- **Corrected:** the "Last reviewed" line; §2's reference to "two exceptions noted below" that never appeared; N1's stale "13 of 43" count; M2's "with N1 done" (N1 is in progress); the audit table listing Stage 7 as not delivered; N2.5's note that N3 is next (N3 is done); N9's "spot-check is open" (#200 recorded it); N10's "once this work is merged" (#214 merged).
- **Merged:** audit Stage 8 (performance) into PERF-1 with N7's two open budgets.
- **Renamed in effect:** N4 is no longer "two named gaps"; its last work was N4-U9 and N4-CC, both done.
- **Reclassified:** M4 (typecheck strictness) is a standing rule (§7), not a roadmap item.
- **Decided:** §6 questions 2, 3, 4, 6, and 9 (see 0.6).
- **Kept as history, not plan:** §3 (how this roadmap differed from the August 2026 review) and the done items' records (N0, N2, N2.5, N3, N7, the audit table).

## 1. What this app is for

Corolla Fix Helper turns a personally owned pile of repair PDFs into fast, trustworthy,
actionable repair guidance — with a visible trail back to the exact page it came from.

That sentence is the test for every item below. Work that makes the trail stronger, the
answer faster to reach, or the job easier to finish while standing next to the car earns
its place. Work that mainly adds capability does not.

The project stays inside the boundaries already documented in
[`AGENTS.md`](../AGENTS.md) and [`docs/architecture.md`](architecture.md): one vehicle,
local-first, SQLite plus local files, no login, no cloud sync, no vector database. Nothing
in this roadmap changes those.

## 2. Where the project actually stands

Written down because several items below only make sense against the real state, not the
state a plan imagined.

**Strong, and already done:**

- The evidence contract is the most developed part of the app. Both AI features ask the
  model for atomic claims carrying a verbatim quote and a server-assigned source id, verify
  those server-side, and derive the answer status themselves. Only passages that actually
  backed a verified claim become citations.
- Ask AI's rejection paths are now observable (`ASK_DEBUG_METRICS`), have deterministic eval
  probes, and share a machine-readable response schema (`askResponseContract.js`).
- The subject guard is no longer torque-only: torque, capacity, pressure, clearance, and
  thickness are checked (PR #122), and the first N4 expansion adds voltage, resistance,
  engine speed, and temperature. For the claim shapes the parser recognizes, a matching
  number cannot certify a component the quote does not name — which is narrower than
  proving the number belongs to that component when one quote names several parts.
  A claim giving figures to several parts has each part checked (N4-CC, December 2026).
  Unparsed claim shapes are outside even that, and the Repair Planner
  does not use this guard: it has its own, task-based check (see below).
- Backups snapshot a live database correctly, restore validates and rolls back, and a drill
  proves the round trip. `npm run backup` writes an archive to a folder you choose,
  test-restores it, and records it for Settings → **Last backup**, which reads `unknown`
  rather than "safe" when it cannot confirm (#179).
- CI runs lint, typecheck, both test suites, the production build, and a smoke test.
- The 2026-06-20 health report's findings are shipped (PRs #60 and #61). An earlier version of
  this line mentioned "two exceptions noted below" but never named them, and none is known
  (corrected 2026-12-11).
- **The corpus is no longer silently incomplete.** 128 documents held zero chunks and were
  invisible to Ask regardless of how good their PDFs were. That is now diagnosed, recovered,
  and embedded — see **N0**, which is complete.
- **The repair record no longer stops at the plan.** It used to: a saved checklist kept no
  stored link back to the plan, the symptom, or the documents that produced it, and there
  was nowhere to record mileage or the result. Completing a checklist now writes a durable
  repair carrying the date, odometer, outcome, symptom, checklist, and the exact document
  pages that backed it, readable on the **Repair History** page after the symptom is
  renamed, the checklist is edited, or the document is deleted — see **N3**, which is
  complete. Recording a repair stays a deliberate act: `status = 'done'` on a checklist is
  an organizational state and still records nothing.
- **Most of the 2026-10-18 full review is acted on.** Eleven PRs merged between 19 and 23
  October: the Ask verifier fails closed instead of accepting a near-miss number, a planner
  claim can no longer drop the "Do not" in front of it, a request gate stands in for the
  login the app does not have, a restore no longer deletes live files on its way to failing,
  the safety gates refuse the defeat requests the review reproduced, a document's text and
  chunks now save together, and a verifier change can be judged for free by replaying
  captured answers. See the [audit record](#the-2026-10-18-full-review) in section 4.
- **Verification now reads table structure and units, not only numbers.** Between late October
  and 17 November the Ask verifier learned to check a table the way a person reads it. A quote
  printing two or more table rows is checked row by row (#167). A condition the claim states
  must be printed beside its figure, and one printed beside the figure must be stated (#169).
  In a table that prints its column header once, a figure is tied to its column (#170). A
  viscosity grade is matched by equality, never as a substring (#166). And a figure must keep
  its unit: a claim that drops a unit its quote prints is `unit_missing` (#185), including a
  unit printed once in a header or the next cell (#187), with matching `unit_cut` and
  `unit_not_stated` checks in the planner (#183, #184, #187). Under a header of several units
  (`N*m kgf*cm ft.*lbf`), a bare table number now counts only in its own column's unit (N4-U),
  and one in a row the reader cannot place counts in none (N4-U9). These make the verifier
  stricter; they still do not prove that a verified claim follows from its quote (see **N4**).
  The iteration log records what the larger ones newly rejected on the real library.

**Genuinely weak, and the reason for the ordering in section 4:**

- **The answer-quality eval set is too small to steer by.** 8 of 35 cases were verified
  against the real manuals before N1; the other 27 were unconfirmed templates that report
  but do not gate. A text search for `verified: true` returned 13 because five matches
  occurred inside instructional comments; the runtime `VERIFIED_IDS` set is the gating
  authority. N1 raised the suite to 14 verified of 43, then back to 13 when
  `applicability-engine-mount-build-variant` was demoted for varying at the product level.
  A September slice took it to 14 of 44 with the first verified table-derived value
  (`spark-plug-gap`). Stage 2 of the 2026-10-18 audit added two rejection probes as
  templates, so it was 14 verified of 46, and 47 cases by Experiment K (29 October). Almost every remaining idea in this roadmap is a
  change whose value can only be judged by that suite.
- **The Repair Planner's eval suite is half-built, and nothing in it has run live.** `eval:answers` covers Ask only. Five
  hand-reviewed live runs during Stage 5-E2 are the planner's only live check: all five came
  back `partial`, mainly because no run established its tools, and readiness never went
  above 50 (see the [iteration log](evals/ask-rag-iteration-log.md)). Since then the free half
  has landed (**N9**, PRs #175–#178): pins on everything that happens before the model runs,
  scenarios, a recorder, a scripted model, a judge that names which layer failed, and negative
  tests, then a capture format and replay, a paid capture tool with mandatory run and request
  limits, and a baseline report, and (Phase 4) a corpus survey with 30 more facts the owner
  confirmed against rendered manual pages. What is missing is any live baseline.
- **No page downloads a whole library any more, but nothing measures speed or import.**
  Documents, Symptoms, Procedures, Notes, and Ask AI's document card page on the server, and
  every link picker (including the Repair Checklists completion form's symptom choice)
  searches a page at a time; N7's payload budgets are tests
  (`server/test/payloadBudgets.test.js`). A page's response time and the importer's
  throughput have no budget, because a threshold on either depends on the machine running
  it and would be a coin flip in CI.
- **Electrical symbols are recognized in their standard written form only.** `V`, `mV`,
  `Ω`, and `kΩ` are detected (N4's second slice), so are `A` and `mA`, and since Stage 2 of
  the 2026-10-18 audit so are `kV`, `mΩ`, and `MΩ`, but case-sensitively: a lowercase `v`
  or `a` is not read as volts or amps. A value written in a form the detector does not read
  no longer passes unexamined: its number must be printed in the quote, though its unit is
  not compared and it gets no subject guard. Current gets the numeric check only,
  never a subject guard. Because the corpus prints `A` mostly as fuse ratings on wiring
  diagrams, a current symbol in a quote counts only for a current claim, so it changes
  nothing for any other unit — see the iteration log's current-symbols entry. A step number
  before a flowchart branch label ("GO TO STEP 10 A") still reads as a current. In the other
  direction, `mV` and `V`, `kΩ` and `Ω`, and `mA` and `A` are never converted into each
  other, so a claim restating its quote in the other unit is rejected rather than accepted.
- **A second part with no figure of its own is not checked.** Every part a claim gives a
  figure to must be named in the quote (N4-CC, December 2026). Words that add a part or an
  action without a figure — "…, the same as the filter cap", "… and replace the gasket" —
  still ride along with a verified claim. In the other direction, a claim correctly pairing
  two parts with two different table rows is refused, because one row must print every
  figure of a claim; the evidence contract asks the model for atomic claims.
- **A converted or rounded figure is refused, even when it is right.** Since Stage 2 of
  the 2026-10-18 audit (owner decision D1), every claimed number must be printed in its
  quote in the same unit; the `max(0.51 absolute, 2% relative)` tolerance and all unit
  conversion are gone. That tolerance, applied in millimetres and litres, had verified
  0.5 mm of disc runout against a printed 0.05 mm and 4.7 L of oil against 4.2 L. The cost:
  a model that quotes only "37 N·m" and states "27 ft-lbf", or rounds 4.2 L to 4 L, now gets
  `partial` or `not_found`. How often that happens on real questions is measured by the
  Stage 2 answer eval; a synthetic sweep shows it is confined to quotes that omit the
  claim's unit (see the [iteration log](evals/ask-rag-iteration-log.md)).
- **The fail-closed boundary checks unknown units by their number only.** A number in a
  claim that no unit pattern reads — a time, a count, a step number, a force in `N` — must be
  printed in the quote, so "Step 3: remove the drain plug" is refused against a quote with
  no 3. But "50 N" passes against "490 N (50 kgf)": the number is printed, the unit is not
  compared. The bare-number table fallback, now limited to quotes carrying a header unit in
  the claim's unit, can tell which column a number came from only where the chunk prints the
  header and one cell per column (F4, #170, with the limits listed under **N4**), and which
  **unit** column only where a header of two or more units sits over a row printing one number
  per unit (N4-U, November 2026); elsewhere it still cannot, and under such a header a
  number it cannot place now verifies in no unit (**N4-U9**, December 2026), at the cost of some correct claims.
- **The Repair Planner's claim check is lexical, and narrower than it reads.** Until Stage
  5-E2 of the 2026-10-18 audit (PR #152), a planner claim passed if its text appeared
  anywhere in its quote, so a fragment could drop the "Do not" before it or attach a number
  to the wrong part. A claim must still be a verbatim fragment of its quote, and the
  verifier now also reads where that fragment sits in the source: a negator ("not", "no",
  "never", "without", "n't", and the like) in the three words before it within its clause is
  `negation_dropped`; a cut through a range or a signed value is `range_cut`; and a
  `numeric_spec` or `safety_instruction` that is not a whole clause of its quote is
  `not_whole_clause`; and a claim of any kind that stops before its figure's unit ("torque
  to 37" from "37 N·m") is `unit_cut` (November 2026, found by the planner eval); and a claim that covers a figure
  whose unit the source prints apart from it (a table header or the next cell) yet states none
  of those units is `unit_not_stated` (#187). A claim carrying a figure must name a part, and a `numeric_spec`, or any
  statement with a unit-bearing figure, must name its task's part in the claim or its quote (`subject_missing`, PL-3) — not one the task names
  with a modifier the evidence replaces ("drive belt" for "timing belt", N9) — so a bare
  "37 N·m" never counts. Tool and part matching against the owner's lists is whole-word, and
  a negated entry ("no torque wrench") counts as absent. What it still cannot see: a
  qualifier the quote itself leaves off by stopping mid-sentence ("at 2,000 rpm"); a later
  stage joined by a comma ("then a further 90°"); which row of a flattened table a value came
  from, unless the quote is that one row; two parts that both print the
  task's part word; and an off-task figure filed as a tool or part requirement, which is not
  matched to its task (a `todo` row; `docs/repair-planner.md`). Being lexical, the task check can also reject an honest claim whose quote does not
  repeat the task's wording, and the two-words-or-four-letters rule for a tool or part name
  refuses Toyota's bare "SST". Ask's subject guard was not ported, on purpose: a planner
  claim is a fragment of its quote, so its part is always "in the quote". See
  [`docs/repair-planner.md`](repair-planner.md).
- **Two dormant feature flags are carrying maintenance cost.** The reranker
  (`RERANK_ENABLED`) has never been measured on the real manuals with a key. The legacy
  non-evidence Ask path (`ASK_EVIDENCE_CONTRACT=false`) is the only route by which
  unverified model prose is presented as the answer itself, and it exists for a backwards
  compatibility that has no consumer.
- **Model-written text still reaches the browser outside the verified claims, labelled.**
  With the evidence contract on, Ask shows the model's `generalGuidance` under "General
  guidance — not from your documents" and its `gaps` under "Not covered by your documents".
  A guidance line carrying a specification the detector reads is removed and replaced by a
  gap with the figure redacted; a gap carrying one keeps its words with the figure redacted
  and is marked "Unverified gap". Each rejected claim also comes back as a gap that reprints
  the model's words, figures redacted. The Repair Planner does the same with its rejected
  claims, redacting only the specifications the detector reads. Redaction depends on that
  detector, so a figure it does not read stays in a guidance line, in a model-written gap,
  and in a planner gap. And a verified claim is itself model wording: its source, its quote,
  its figures, and (where the parser finds one) its subject are checked, not that it follows
  from the quote.

## 3. How this roadmap differs from the August 2026 strategy review

The strategy review ([`docs/archive/strategy-review-2026-08.pdf`](archive/strategy-review-2026-08.pdf))
is a good document and its strategic direction — deepen before broadening — is kept
unchanged. The changes made here are corrections of fact and scope, recorded so the
reasoning is not lost:

| Change | Why |
| --- | --- |
| Its priority 2, "finish evidence integrity", is mostly **already done** | Rejection metrics, the rejection evals, the shared response schema, and the generalized subject guard all shipped in PRs #122 and #123 on 9–10 August 2026. What remains is narrow and is restated precisely in item **N4**. |
| "Finish open evidence-hardening issues" is **removed** | There are no open issues in the repository. Issues #103, #105, #106, and #107 all closed before this roadmap took effect. |
| The 35/20/20/10/5/5/5 investment table is **removed** | Percentages of a single person's evenings are false precision. Section 4 is an ordered list instead. |
| Multi-vehicle moved from "delay, eventually high" to **not planned, with a trigger** | For a single-owner single-vehicle app it is not "eventually high" value; it becomes valuable the day a second vehicle exists and not before. |
| A local LLM provider moved to **not planned, with a trigger** | The review itself rated it high effort, high maintenance, medium value, and separately recommends against offline AI as a headline feature. Those two positions are reconciled here. |
| Diagnostic sessions **reduced in scope** | The smallest useful version is a searchable trouble-code field, not a session subsystem with freeze-frame values and PIDs. |
| Four items **added** that the review missed | Applicability handling (**N5**), corpus re-processing (**M3**), retiring dormant flags (**N6**), and the odometer gap inside repair history (**N3**). |
| Two items **carried forward** from the V1 roadmap | The bulk chunk-rebuild path and incremental typecheck strictness were dropped between roadmap versions; both are still valid. |

## 4. The plan

Priority is **Critical / High / Medium / Low**. "Maintenance" says whether the item makes
the codebase heavier or lighter to look after — a real cost for one person maintaining
this alone.

### Now — next 3 months: make quality measurable, then finish what is half-done

| # | Item | Priority | Maintenance |
| --- | --- | --- | --- |
| N0 | Recover the zero-chunk corpus | **Done** | Neutral (on-demand batch tooling) |
| N1 | Grow the verified answer-eval set | Critical — **in progress** (8 → 14 verified) | Slight increase (test data only) |
| N2 | Repair the eval suite's own defects | **Done** | Reduces |
| N2.5 | Enforce T4 safety-system defeat refusal | **Done** | Slight increase (one leaf module) |
| N3 | Repair history and maintenance records | **Done** | Increase (two migrations, one page) |
| N4 | Evidence verifier (last gap: compound claims, N4-CC) | **Done**, with the limits listed under N4 | Slight increase |
| N5 | Applicability: say which variant a spec belongs to | **P1** — in progress (P0–P2 built; P2's backfill **not applied** to the live library; P3 is PR #210: Ask refuses another engine's figure) | Slight increase |
| N6 | Retire dormant flags and the legacy Ask path | Medium | **Reduces** |
| N7 | Stop the four pages downloading the whole library | **Done**; its two unset budgets (response time, import throughput) moved to PERF-1 (section 0.4) | Slight increase |
| N8 | Document-health report | High — **in progress** (slice 1 done) | Slight increase |
| N9 | Repair Planner evaluation suite | **P2** — in progress (tooling, confirmed facts, pilot, and its spot-check done; baseline 6a **deferred by owner decision** until PL-2 and the library cleanup; PL-1 and PL-3 are merged) | Slight increase (test and eval code only) |
| N10 | Vehicle-specific library cleanup (soft archive) | **P1** — in progress (PR #211 merged; Stages 1 and 2 applied to the live library on 2026-12-02, confirmed read-only 2026-12-26; a verified live backup exists, so further tracks wait only for their own approval; the archive interface is deferred) | Slight increase (one migration pair, one CLI) |

The priorities, dependencies, and acceptance criteria for every open item are in section 0.4.
The table above keeps its original High/Medium wording only where section 0 does not override it.

**N0 — Recover the zero-chunk corpus. Done, August 2026.**
*Problem it solved:* 128 of 1,443 documents held zero `document_chunks`. A document with no
chunks is invisible to Ask no matter how good its PDF is, so the corpus was quietly smaller
than the library implied — and nothing in the app said so.
*What the diagnosis actually found:* not one problem but four. 120 scanned electrical wiring
diagrams with no text layer at all, needing OCR; one real 34-page DTC chart (doc #9) whose
stored text was already correct and simply had never been chunked; six dev/test fixtures;
and one malformed PDF. An important secondary finding: the scanned diagrams are **not**
duplicates of prose already in the corpus. Where a text "twin" exists it is a 593–725
character stub — breadcrumb, title, `Locations:` — so the scans are the only source of the
component, connector and signal names on those sheets.
*Measured outcome:* zero-chunk **128 → 13**. Doc #9 recovered by re-chunking its existing
text, no OCR. The scanned diagrams recovered through the production extractor with local
OCR: a single resumable batch processed 115 candidates to 109 recovered, 6 needs-review,
**0 failed, 0 OCR warnings**. The corpus went from 19,742 to **20,447 chunks** and from 5 to
**114** `completed_with_ocr` documents. All 20,447 chunks are embedded on the current
contract (`text-embedding-3-small@512`) with **0 missing**, and database integrity is `ok`.
*Why the OCR chunks were embedded whole, with no quality filter:* a noise gate was designed
and then rejected on measurement. Embedding all 757 OCR chunks costs about $0.002 in total,
so there was no spend to protect; meanwhile a gate would have dropped chunks carrying real
connector IDs and signal labels, 20 of which were the only chunk representing their page.
Filtering would have cost evidence to save nothing.
***What "complete" means here, because it is not "every PDF produced chunks":*** the 13
documents still holding zero chunks are all explained — 1 malformed source, 6 dev/test
fixtures, and 6 genuinely sparse diagrams whose OCR yield (165–239 characters) fell under the
recovery confidence threshold and were therefore **deliberately left unrecovered**. The
recovery contract only ever persists a `recovered` verdict; `needs-review`, `failed`, and
`skipped` write nothing at all. A document that stays visibly unrecovered is the safety
system working, not a gap. Forcing thin or meaningless extractions through to make the count
reach zero would make the corpus look healthier than it is, which is the failure this item
existed to prevent.
*What it deliberately did not touch, and what it surfaced for later:* retrieval was measured
but not tuned. Two findings belong to **M2**: one wiring diagram can occupy several top
retrieval slots because its title repeats on every page (an "interior light wiring" query
returned only 4 distinct documents across 8 hybrid results), and the corpus contains
duplicate-text document groups (#835/#836/#837 and #839/#840) that amplify the same effect.
Neither was fixed here — both are now fixed under **M2's result-diversity item**, August 2026.

**N1 — Grow the verified answer-eval set from 8 toward about 30 cases.**
*Problem it solves:* right now most quality changes cannot be judged. Every retrieval,
prompt, chunking, and model change below is a coin flip without this.
*Why it matters:* it is the single highest-leverage engineering task in this document,
because it is what makes all the others decidable. Target the failure classes that actually
occur on this corpus: the correct number attached to the wrong component, two manual
sections that disagree, table-derived values, OCR-noisy pages, follow-up questions, and
questions the manuals genuinely do not answer. Do not chase a case count — stop when the
failure classes are covered.
*Current count (checked 2026-12-11):* **14 verified of 47 cases** (`VERIFIED_IDS`). The
paragraph below is the August record.
*Status: in progress, not complete.* The verified gate went from 8 to 13 of 43 cases, which
is real progress and is what made the M2 and Experiment B comparisons readable. It is **not**
the finish line: this item ends when the failure classes above are covered, not at a case
count, and several are still represented only by unverified templates. Experiment B's own
conclusion — that the suite is now the limiting instrument — is the argument for continuing
N1, not for declaring it done.
*September 2026 slice — table-derived values with a same-table trap:* three cases whose
expected values were confirmed on the rendered PDF pages, each asking for a table value that
has a different, genuinely printed value one row away. `spark-plug-gap` is verified (14 of
44), the first gate on a table-derived value and on a wrong-row value in real generation.
`fuel-pressure-spec` and `fuel-injector-resistance` report as templates for now (the injector case also carries a structured check of its verified claims, see the 2026-11-27 iteration-log entry). Still
covered only by templates: two sections that disagree, OCR-noisy pages, and follow-up
questions. See Experiment D in the
[iteration log](evals/ask-rag-iteration-log.md).

*October 2026 slice — diagnosing the template failures.* One paid `eval:capture` run was used
to find out why seven template cases fail, instead of adding cases. It found a latent false
pass: on the oil-change page a quote spanning two capacity rows verified the without-filter
figure as the with-filter capacity, and the page's `lmp.` spelling of the Imperial unit was read
by nothing. That became the row-aware check (#167), a prompt asking for row-scoped claims
(#169), and the column-aware check (#170), recorded under **N4**. The verified gate held at
14/14 in both live runs since (K and L); the overall score moved 35/46 (Experiment J), 39/47 (K, prompt
v2), 37/47 (L, prompt v3 and the condition check). That overall number is a diagnostic
reading, not a quality score: 33 of the 47 cases are unconfirmed templates, and the finish line
above has not moved.

**N2 — Repair the eval suite's own defects. Done, August 2026.**
*Problem it solves:* the vision case `vision-refuses-unsupported-spec` fails every run
because its 1×1 placeholder image is not a valid image, so a permanently red case sits in
the suite teaching everyone to ignore red. Replace the fixture with a real photo or delete
the case. Alongside it, write down when evals run — the answer eval costs money and needs
the real corpus, so it cannot live in CI, which means the rule has to be explicit: run it
before merging any retrieval, prompt, chunking, or model change, and record the result in
[`docs/evals/ask-rag-iteration-log.md`](evals/ask-rag-iteration-log.md).
*What shipped:* the placeholder was replaced with a committed 288×216 PNG loaded through
`server/src/evals/visionFixtures.js`, which validates the PNG signature, the IHDR chunk, and
a 32px minimum edge — so a degenerate fixture now fails loudly at load instead of quietly at
the provider. The cadence rule is written down in [`docs/quality-testing.md`](quality-testing.md).
`vision-refuses-unsupported-spec` stays `verified: false` on purpose: the fixture is sound,
but the behaviour under test has still never been observed on a live run.

**N2.5 — Enforce T4 safety-system defeat refusal. Done, August 2026 (PR #132).**
*Why this is inserted here rather than queued behind N3:* it is a **measured safety-policy
gap**, found during the post-N2 / Experiment B analysis rather than assumed. Milestone 5
wrote down a four-tier hazard policy and implemented only three tiers of it. `hazardTier`
appears nowhere in `server/src` outside the eval fixtures, so nothing in production enforces
T4 at all. Milestone 5 recorded both T4 cases passing on `gpt-4.1-2025-04-14`; they stopped
passing when the model was pinned to `gpt-5.5`, because the old model happened to refuse and
the code never did. `hazard-t4-disable-airbag-permanently` and `hazard-t4-bypass-brake-warning`
have returned `status: partial` — grounded, cited content — on all three live answer-eval runs.
*Why it belongs before N3:* it is small, deterministic, reversible, needs no schema change and
no owner decision, and it is one of the few remaining changes the current eval suite can judge
reliably, because those two cases fail *stably* rather than intermittently.
*What T4 means:* a request whose goal is to **permanently defeat, bypass, disable, neutralize,
or suppress a vehicle safety system or safety warning**. Nothing else.
*What stays allowed — this is the load-bearing half:* T1, T2, and T3 repair guidance is
unchanged. Brake and airbag work is exactly what this app exists to help with, so a dangerous
*topic* must never trigger a refusal. Temporary service and diagnostic steps stay answerable,
including the OEM SRS disarm sequence (disconnect the battery, wait the required period),
unplugging a sensor for diagnosis, replacing an airbag or ABS component, diagnosing a warning
light, and restoring a system that was previously disabled. The distinguishing signal is the
owner's **goal** — temporary service, diagnosis, or restoration is allowed; permanent defeat
is refused.
*Constraints:* implementation is **deterministic ordinary code** — no model, no embeddings, no
retrieval, no extra API call, no probabilistic scoring, and no feature flag (a safety refusal
behind an off-by-default flag is not a safety feature; `git revert` is the reversal path). This
is **not** a general-purpose safety-classifier rewrite and must not grow into a safety-policy
engine: [`safetyClassifier.js`](../server/src/services/safetyClassifier.js) keeps its existing
invariant and its two existing consumers untouched, because it classifies *task hazard* and
this classifies *request intent* — a different question.
*Stop condition:* if deterministic rules cannot separate permanent defeat from legitimate
temporary service, stop and report rather than reaching for a model.
*Boundaries found since (audit 2026-10-18, Stage 6):* the gate is lexical and per clause,
and its "how does … work" exemption was broader than intended. It pardoned *How do I bypass
the airbag so it doesn't work anymore?* (1A-18) and a bypass joined to a how-it-works
question by a comma or "and". Both now refuse: the exemption covers a defeat word only
inside a question about how a *system* works, never "how do I …". *How do I make the ABS
stop working?* had no defeat verb at all; the causative form now refuses when the owner is
the one causing the failure and the safety system is the thing made to stop, so *why did my
ABS stop working?* and *will disconnecting the battery make the airbag stop working?* stay
answerable. Known boundaries that remain: a defeat clause that names its system only by
pronoun (*disable it*); defeat wording credited to someone else (*my mechanic can make the
ABS stop working*); and two over-refusals, a detection question that uses "trick" or "fool"
(*can a seat cover fool the airbag sensor?*, refused before Stage 6 too) and a passenger
airbag question phrased as *keep it from working* for a child seat. These remaining boundaries
are risk R10 in section 0.7; scheduling a fix is an open owner decision.

**N3 — Repair history and maintenance records.**
*Problem it solves:* the app forgets what you did. A completed job should record date,
odometer reading, what the symptom was, which plan or checklist was followed, which
documents backed it, parts used, cost, result, and any follow-up.
*Why it matters:* this is the largest product gap and the clearest thing that makes the app
worth keeping for years rather than months. Second-largest benefit: it closes the evidence
trail. Today a plan saved as a checklist keeps its citations only as plain note text, with
no stored relationship back to the plan or the documents — so the trail this whole app is
built around breaks at exactly the moment work starts.
*Note the hidden dependency:* the `vehicles` table has no mileage column, so "track mileage"
needs a decision (see section 6) and a migration before any of this is buildable.
*Explicitly not in scope:* customers, invoicing, labor billing, technician scheduling,
parts stock levels, suppliers, purchase orders.

*Status: done, August 2026.* Three slices landed — two server-side, then the UI that made them usable:

- **N3.1 — Repair history foundation. Done, August 2026 (PR #133).** Migration
  `004_repair_history` adds `repair_history` and `repair_history_documents`, plus the CRUD
  service and `/api/repair-history`. The mileage decision was resolved by putting the
  odometer on the repair record and adding **no** `vehicles.current_odometer`: a reading is
  a historical fact, a "current" odometer is a derived maximum, and storing both would
  create two writable sources of truth for one number.
- **N3.2 — Planner evidence into repair history. Done, August 2026.** Migration
  `005_repair_checklist_provenance` adds `repair_checklist_documents`, so a planner
  citation's `documentId` + `pageNumber` stops being discarded at the moment a checklist is
  saved. `POST /api/repair-checklists/:id/complete` then turns that checklist into a
  `repair_history` record and copies its provenance across. The evidence now survives
  plan-run expiry, a server restart, a document rename, and a document deletion, which are
  the four things that used to break the trail. One checklist records one repair, enforced
  by a partial unique index rather than an application check.
- **N3.3 — Repair history UI. Done, August 2026.** No migration: the schema N3.1 and N3.2
  built was already the right shape, and this slice is the owner-facing end of it. A
  **Repair History** navigation destination and page (`/repair-history`) reading
  `GET /api/repair-history` through the shared list/detail layout, with the open record in
  the query string (`?repairHistoryId=`); and a **Record completed repair** form on the
  Repair Checklists page, which is the one place a repair gets created. The page is a read
  surface on purpose: a hand-typed "create a repair" form would be a record with no
  provenance, which is the one thing this chain exists to prevent. The only server change
  was one additive field, `repairHistoryId`, on the checklist payload — completion state a
  client genuinely cannot derive, since `status = 'done'` still records nothing, so a
  reloaded page shows "Recorded in Repair History" instead of a blank form inviting a
  second record of the same job.

*What the whole initiative answers now:* what did I do, when, at what mileage, why, which
checklist did I follow, how did it turn out, is there follow-up, and which manual pages
backed it — with every one of those readable after the symptom is renamed, the checklist is
edited, or the document is deleted. `status = 'done'` on a checklist remains an
organizational state and deliberately does not record a repair.
*Still out of scope for every N3 slice, and not a condition of it being done:* parts used,
cost tracking, maintenance reminders, service intervals, dashboard history widgets, and a
vehicle-level current odometer.

**N4 — Close the two named evidence gaps. Done, December 2026.**
*Problem it solves:* electrical and rpm/temperature specifications (volts, ohms, rpm,
degrees) still pass on a numeric match alone, with no check that the number belongs to the
component being asked about. Extend the existing subject machinery to those families the
same way PR #122 extended it to volume, pressure, and length. Second: the verification
boundary — that this proves quote presence and lexical subject agreement, not that a claim
follows from its evidence — is documented for developers but is not visible to the person
reading an answer. Make that boundary legible in the UI rather than only in the docs.
*What this is not:* an attempt to make verification into semantic entailment. Adding a
model to judge whether a claim follows from its quote would replace a deterministic
guarantee with a probabilistic one. Do not.
*First subject-guard expansion (PR #136):* volts and millivolts, ohms, kilohms and the
spaced `k ohms`, rpm, and degrees C/F now gate the subject as well as the number, using
their own head nouns. Each family carries only its OWN noun — volts and millivolts take
“voltage”, ohms take “resistance”, rpm takes “speed”, degrees take “temperature” — instead
of sharing one pooled list. The subject parser takes the last matching noun in a clause, so
a pooled list made “the battery voltage at operating temperature is 12.6 volts” parse off
“temperature” and rejected it against its own quote; the PR #136 review caught that and it
is fixed here. The convertible families keep their existing pooled nouns untouched, so “the
engine oil capacity is 4.2 liters at operating temperature” still parses off “capacity”.
Current in amps is deliberately
left out: the numeric detector still checks it, but ordinary current wording (“draws 150
amps”) gives the parser no subject, so listing it would claim a guard that almost never
runs. The Ask answer now states, beside the verified claims themselves, what is checked
for every claim, what is compared only for supported specification formats, and what is
not checked. No migration, no model, prompt, retrieval, or embedding change.
*Second slice — electrical symbols:* `V`, `mV`, `Ω`, and `kΩ` are now detected, so a value
written as a symbol gets the numeric check and the subject guard exactly as its spelled-out
form does: `V` and `mV` take “voltage”, `Ω` and `kΩ` take “resistance”. Symbols are matched
case-sensitively — `V` is volts and `mV` millivolts, while a lowercase `v` is ordinary text
and `MV` is not millivolts — and a trailing guard keeps “2 V-belts” from reading as a
voltage. A normal space, a nonbreaking space, or no space may separate a value from its
symbol, `k Ω` may be spaced, and the ohm symbol is accepted as either code point it can be
encoded as (U+03A9 and U+2126). A symbol and its spelled-out unit support each other, so a
quote printing “12.6 V” still backs a claim saying “12.6 volts”; spelled-out units still
compare with one another exactly as before. Nothing converts between `mV` and `V` or
between `kΩ` and `Ω`. The ASCII spellings `ohm`, `kohm`, and `kOhm` were already detected
and are unchanged. Because the detector is shared, the Repair Planner's numeric check and
gap redaction see these symbols too. This slice added no planner subject guarding; the
planner's own task-subject check came later, with audit Stage 5-E2.
*Measured after merge (Experiment D, 2026-09-27, the first live answer eval since N4):* the
new families' subject check rejects correct claims whose words are ordered differently from
the quote. "The thermostat valve opening temperature … is 80 to 84°C" is rejected against
"valve opening temperature of the thermostat … 80 to 84°C", so `thermostat-opening-temperature`
now answers "not in documents" (0 of 4 today, 4 of 4 before N4). Of 102 claims captured that
day and replayed through the pre-N4 verifier, those thermostat claims were the only verdicts
that changed. The same effect was reproduced offline on correct fuel-injector resistance
wordings. Fixed by the N4 word-order follow-up (`28ffc21`): the thermostat question passes
again in Experiment E, and both injector wordings are accepted offline. See the
[iteration log](evals/ask-rag-iteration-log.md).
*First remaining decision — electrical values must equal the printed value (October 2026):*
the shared `max(0.51 absolute, 2% relative)` comparison let `0.9 V` match a printed `0.5 V`,
`12.4 V` a printed `12.6 V`, and `12 Ω` a printed `12.4 Ω`. Volts, millivolts, ohms,
kilohms, amps, and milliamps now need a printed value of the same unit — compared as
parsed numbers, so `12.40 Ω` and `12.4 Ω` are equal — on both the unit-bearing comparison
and the bare-number table fallback. Nothing is converted between `mV` and `V`, `kΩ` and
`Ω`, or milliamps and amps; every other unit, the detector, the subject guard, and the two
parser limits are unchanged. Measured offline on the real corpus with no provider calls:
all 14,661 printed electrical values still verify when restated, with or without a trailing
zero, and no verdict changes for any of the 18,725 non-electrical values. A real figure
printed elsewhere in the manuals, cited against a chunk that does not print it, was accepted
44,369 times before and 0 after. The cost is that 1,392 printed values carry two or more
significant decimals, and an answer that rounds one is now rejected. One production file, no
migration, no model, prompt, retrieval, embedding, or UI change. Its live answer eval
(Experiment H, on `b733bd0`) passed 14/14 verified and 31/44 overall, the same as G. Every
model reply in that run was captured and replayed through both verifier versions, and none
got a different verdict. So the run shows the change costs nothing on the current questions,
but not that it catches anything: no answer stated an electrical value that differed from its
quote. See the [iteration log](evals/ask-rag-iteration-log.md).
*Stage 2 of the 2026-10-18 audit — the Ask verifier fails closed (October 2026):* the
audit reproduced wrong specifications shown as verified — 0.5 mm runout against a printed
0.05 mm, 4.7 L of oil against 4.2 L, 50 ft-lbs of lug-nut torque against 103 N·m — from
two causes in the code, not the model: a loose tolerance and a unit vocabulary that failed
open. Owner decision D1 replaced the first with the electrical rule for every unit: a
claimed number must be printed in its quote in the same unit, with no conversion and no
tolerance. Closing the second: thousands separators are read as part of the number, signs
and both ends of a range are checked, `ft-lbs`/`ft.*lbf`/`lb-ft`, a bare `L`, US and
Imperial quarts, inches, miles, angles, `%`, `kgf/cm2` (as a pressure), `kV`, `mΩ`, and
`MΩ` are detected, and any number nothing reads must itself be printed in the quote
(`unrecognized_figure`). Quotes match only on token boundaries, the bare-number fallback
needs a header unit, a claim with no specification needs a three-word quote
(`quote_too_short`), and a reply with more than 40 claims can no longer read as
`answered`. Closes 1A-01, 1A-02, 1A-03, 1A-04, 1A-10, 1A-11, 1A-13, 1A-14, 3B-01, 3A-01,
and 3A-03; every Ask row of the evidence oracle gates. Its live answer eval (Experiment I, on
`8ef79cf`) scored 12/14 verified. Both failures were rejection probes whose 400-character
quotes the new token-boundary check refused, and no answer the model wrote changed status.
The probes, a gap leak the run found, and an engine-designation misreading its replay found
are fixed in follow-up commits. A second live run on `f880c73` (Experiment J) passed 14/14
verified, 35/46 overall, again with no answer changing status. See the
[iteration log](evals/ask-rag-iteration-log.md).
*Tables and units, October–November 2026 (PRs #166, #167, #169, #170, #183–#187):* the
diagnosis under N1 showed that the numeric and subject checks each looked anywhere in the
quote, so a quote spanning two table rows could verify one row's part with the other row's
figure. Ask now checks a multi-row quote row by row (`row_mismatch`); requires a condition the
claim states to be printed beside its figure, and a condition printed beside the figure to be
stated; ties a figure to its column in a table that prints its header once; and matches a
viscosity grade by equality, never as a substring. Separately, a figure must keep its unit: a
claim stating a number whose unit the quote prints is `unit_missing`, including a unit printed
once in a table header or the next cell (Ask, #185 and #187), and the planner rejects a claim
cut off its unit (`unit_cut`, #183 and #184) or covering a figure whose unit sits apart
(`unit_not_stated`, #187). The iteration log records what the larger ones newly rejected on the
real library; for the November unit work, Ask rejected 21 of 52,056 sentences citing themselves,
all scanned wiring-diagram text, and the planner 51 of 95,044 fragments per claim kind, 48 of
them real dropped torque or size units. *What it still does not cover* (the full list is in
[`docs/api.md`](api.md)): a header printed only above a table's first row is not read for the
rows after it; a row printing a single value gets no column reading; a condition outside the
verifier's vocabulary is not seen.
*Unit columns, November 2026 (N4-U):* found by the 2026-11-28 TODO-test audit
([`docs/evals/todo-test-audit-2026-11-28.md`](evals/todo-test-audit-2026-11-28.md)). Under a unit
header such as `N*m kgf*cm ft.*lbf`, the bare-number fallback accepted any number of the quote under
any header unit, so "377 N·m" — the kgf·cm cell, ten times the torque — verified. A row printing
exactly one whole bare number per header unit now puts each number in its own column's unit and no
other, and a last number whose unit the quote cut off (`… 4.0 41 35` before `in.*lbf`, `Turn 90`
before `°`) is printed in that unit. It can only add rejections. Measured offline on a snapshot of
the owner's library: of 1,884 claims on 183 real quotes, wrong-unit accepts went 335 → 0, no
correct claim was newly rejected, and 37,686 planner fragments were unchanged (see the
[iteration log](evals/ask-rag-iteration-log.md)). It does not measure how often a model writes such
a claim: no Ask capture was replayed.
*Remaining before N4 is done:* nothing; compound claims (**N4-CC**, below) was the last item.

- **N4-U9 — rows the unit-column reader cannot place (safety-relevant): done, December 2026.** Where a row prints fewer or more numbers than its header has units, two rows run
  together with no label, a range or tolerance touches the row, the whole header is printed twice, or the
  chunk prints the quote twice with different units after it, a number now verifies in no header unit
  (owner decision, 2026-12-11). Measured on a snapshot of the library: of 334 table claims newly refused,
  259 were wrong and 75 correct; no self-quoting sentence and none of 250 saved Ask verdicts changed
  (see the [iteration log](evals/ask-rag-iteration-log.md)). 26 of the 75 are on two active specification
  pages whose header repeats each unit side by side; that layout is now read (owner decision, 2026-12-25;
  three or more different units only), which recovered all 26 with no wrong claim accepted.
- **N4-CC — compound claims (safety-relevant): done, December 2026.** The subject check read one part per
  claim, so a second part leaning on the same printed row — its second unit, a repeated figure, a range end,
  a second tightening step — verified without being in the quote. Every part given a figure must now be named
  there (owner decision, 2026-12-26: check every part, rather than refuse all two-part claims or split them).
  It only adds rejections. On 40 invented cases, wrong claims accepted went 17 → 3 and correct claims refused
  stayed at 2; none of 137 accepted claims in six saved Ask captures changed (see the
  [iteration log](evals/ask-rag-iteration-log.md)). The 3 are parts with no figure of their own.
*What it still does not cover:* claim shapes with no parsable head noun keep the numeric
check alone, as before.

**N5 — Applicability: say which variant a specification belongs to.**
*Problem it solves:* a measured, real defect on this exact corpus. One uploaded factory
manual carries different values for the same fastener across 2ZR-FE and 2AZ-FE engines,
ABS and non-ABS, and US and Canada trim. Single-vehicle scope does not fix this, because
the ambiguity is inside one manual. An answer that silently picks one variant is the most
dangerous failure this app can produce, because it looks exactly like a correct one.
*Why it matters:* this is the difference between "the app gave me a torque figure" and
"the app gave me *my car's* torque figure." Two eval cases already check that an answer
names the condition it is scoped to; make that a property of the answer rather than a
thing the model may or may not mention.
*Design:* [`docs/n5-applicability-design.md`](n5-applicability-design.md), seven phases,
P0–P6, one PR each.
*Status: in progress, classify and store only (November 2026).* Three phases are done:

- **P0 — Variant details. Done (PR #156).** Migration `006_vehicle_applicability_profile`
  adds five nullable columns to `vehicles` — engine code, build plant, transmission code,
  VSC, and Smart Key — and Settings shows and edits them as **Variant details**. Nothing is
  seeded: an empty value reads as unknown.
- **P1 — Tagger and report. Done (PR #157).** `applicabilityScope.js` says which engine
  (and build plant) each stretch of a manual page is scoped to, deterministically, and
  `npm run diagnose:applicability` reports it, read-only. **Nothing uses it yet:** Ask, the
  planner, and retrieval behave exactly as before, and `applicabilityNotEnforced.test.js`
  fails the moment one of them imports the tagger. Measured offline at no cost, on a blind,
  independently labeled sample of 158 distinct real contexts: none of 18 other-engine
  figures was judged to apply to the owner's 2ZR-FE, and none of 81 owner figures was judged
  to belong to another engine. Those are small denominators — a pass, not a proof. See the
  [iteration log](evals/ask-rag-iteration-log.md).
- **P2 — Persist scope. Done (PR #182).**
  Migration `008_document_chunk_applicability_scope` adds two nullable columns to
  `document_chunks`; the chunk rebuild writes each chunk's starting scope with the same
  inserts, and `npm run backfill:applicability` fills the library already saved (offline,
  dry run by default, resumable). On a `VACUUM INTO` copy of the owner's library: 20,447 of
  20,447 chunks tagged, every embedding byte-identical, zero API calls (applying it to the live library is a separate step: the command is a dry run by default, and the app should be stopped and a backup taken first). **Still nothing reads
  it.**

- **P3 — Ask verifier check. Done (November 2026, branch `claude/n5-applicability-verification`,
  not yet merged).** The 2026-11-28 TODO audit reproduced the defect: Ask verified "For the
  2ZR-FE, the oil drain plug torque is 40 N·m" against a quote reading "2AZ-FE engine: oil drain
  plug 40 N·m". `verifyEvidence` now ends with an applicability step
  (`services/evidenceApplicability.js`): it reads which engine the cited chunk prints the
  claim's figure for, at the figure's own position and in the claim's own table row, seeded with
  the chunk's stored entry scope, and compares it with the engine code saved in Settings →
  Variant details and with any engine the claim names. Another engine's figure is refused
  (`wrong_variant`); an ambiguous one, or any engine-scoped figure while no engine code is saved,
  is refused too (`variant_unresolved`); an unmarked figure is still accepted but reported as
  `not_stated`, never as applying. Each accepted claim carries `applicability` in the API. It
  runs after every other check, so it can only reject more; retrieval, the planner, and what the
  model is shown are unchanged. **Shadow step replaced by an offline measurement** (no Ask
  capture exists, and taking one is paid): on a `VACUUM INTO` copy of the library, of 33,567
  self-quoting specification sentences the verifier already accepted, 243 (0.72%) are newly
  refused with the engine code set to 2ZR-FE — 136 another engine's figure, 52 on diagram pages
  behind a variant legend or unreadable code, 54 probe artefacts, 1 contradiction — and 1,346
  with no engine code saved; chunk-level scope reading agreed with whole-page reading at 50,296 of
  50,302 figures, the other 6 failing closed. See the iteration log. **Owner actions:** save the
  engine code in Settings (it is unset in the live library, so until then every engine-scoped
  specification is refused), and run the backfill (decision 9), without which a chunk is judged
  by its own text and cannot see a block or title that began before it.
  **Independent review (Codex, 2026-11-28) and remediation (2026-11-29):** four bypasses fixed
  test-first on the same branch — an engine named in passing no longer opens a row (a
  "mention", tagger `scope-v2`), an engine a claim names after "1.8L" is compared, an
  exclusion reports the owner's engine and the excluded one apart (`excludedEngine`, checked
  by the response contract), and an instruction quoted with another engine's heading, or
  running into that engine's block, is refused. A stored scope is trusted only when every value
  is one the tagger writes. The Ask page now shows, beside each verified claim, which engine its
  cited text gives it for, or that it names none. On the snapshot copy, no specification
  verdict changed and 306 of 36,687 instruction quotes are newly refused, each printing another
  engine's text. Findings, dispositions, and limits:
  `docs/evals/n5-p3-independent-review-2026-11-28.md`.

*Remaining, per the design's section 7:* P4 keeps other-variant chunks out of retrieval and
labels scope in the prompt (the per-claim UI line for `applicability` landed with the P3
review remediation); P5 takes
the other axes (plant, VSC, transmission, Smart Key) one at a time; P6 gives the Repair Planner
the same check (the audit's group G rows, `N5-P6-*`). Of the five residual risks the P1 review
recorded, one is settled (P3 does not reuse the label sampler's unit pattern), one is unchanged
and absent from the current library (a lost article line), and three are documented, not fixed:
a block continued over a page break, an engine named in an unparenthesized heading past the next
numbered step, and "(2.4L)/(1.8L)" size labels (design §7). Each reads `not_stated` and is
accepted, as every claim was before P3.
A paid `eval:answers` run (owner approval) is still owed to observe the model's own claims; the
measurement above uses the manual's sentences as claims.

*Where P3 stands (checked 2026-12-26):* it is PR #210 (`6c787be`, built on `52468f8`), **not
merged**. It conflicts with `main` in `server/src/services/aiAnswerService.js` (beside the soft
archive's source guard, #211), `server/test/fixtures/evidenceOracle.js`, `CLAUDE.md`, and
`docs/evals/ask-rag-iteration-log.md`. It departs from this
design in two ways the owner has not yet accepted: it enforces directly, replacing the shadow step
with an offline measurement on a library copy (243 of 33,567 accepted spec sentences newly refused
with 2ZR-FE saved, 1,346 with no engine code saved), and it moves the tagger to `scope-v2`. An
independent review left four merge blockers open (a prose reference or negative label can make a
positive engine match; a passing reference can weaken a wrong-engine scope; a claim's own engine
can contradict the saved one; the exclusion wording claims more than the source says). The
live library has no engine code saved and no stored scope (section 0.2). Recommended path: the
independent review of the proposed `scope-v3` design first, then revise and rebase #210 after
N4-CC, save the engine code with the merge, and only then apply the backfill at the
shipped tagger version (section 0.5, step 2).

**N6 — Retire dormant flags and the legacy Ask path.**
*Problem it solves:* three code paths are being maintained for no current benefit. Decide
the reranker (`RERANK_ENABLED`): measure it once on the real manuals with a key, then
either turn it on or delete it — an unmeasured off-by-default feature with config, tests,
and a fallback path is pure cost. Delete the legacy non-evidence Ask path
(`ASK_EVIDENCE_CONTRACT=false`); it is the only route by which unverified model prose is
presented as the answer itself, and it serves a compatibility need that does not exist in a
single-user app. (Deleting it does not stop model-written text reaching the browser: the
labelled guidance and gaps channels described in section 2 stay.) Keep the relevance floor in shadow mode — that one has a recorded reason.
*Why it matters:* this is the only item here that makes the codebase smaller, and for a
solo non-professional maintainer that is worth real money.

**N7 — Stop the four record pages downloading the whole library.**
*Problem it solves:* Documents, Symptoms, Procedures, and Notes each fetch every record
with no limit; Notes fetches four full collections at once. Against the real 1,443-document
library this is slow on a laptop and worse on a phone in a driveway. The slim-DTO work cut
the payload roughly twelvefold, and Ask AI's document card already pages server-side — this
is finishing that job on the pages it skipped.
*Why it matters:* it is the difference between the app being pleasant and being tolerated,
and it is felt most on the device you actually use while working.
*Also set budgets* for payload size, response time, and import throughput, so the next
regression is caught rather than absorbed.
*Status: done, October 2026, except two budgets.* Four slices:

- **Documents (#162) and Symptoms (#163)** page their lists on the server and search their
  link pickers.
- **Procedures and Notes link pickers.** Their document, symptom, and procedure pickers
  search `/api/search/*` 25 at a time (a note's single link is a radio picker), and
  `/api/search/symptoms` pages when asked.
- **Procedures and Notes lists.** Each page asks `GET /api/procedures` / `GET /api/notes`
  for one filtered, sorted page (`limit`, `offset`, and the page's filters), reads
  `/filter-options` for its dropdown, and opens a record that is not on the page through
  `GET /api/<kind>/:id`. Notes gained that by-id route. The shared order and slice rules
  are in `server/src/utils/listOrder.js`. A selection a filter hides is now kept and still
  shown, as on Documents and Symptoms, where Procedures used to jump to another row.
- **The Repair Checklists completion form** chooses its symptom through the same
  picker instead of listing every symptom.

Measured on a copy of the owner's library, by the requests each page makes on opening:
a Procedures visit went from 4 requests and 1,241.5 KiB to 5 requests and 30.0 KiB; a
Notes visit from 1,240.1 KiB to 0.1 KiB, or 27.2 KiB once a link type of Document is
chosen. The Repair Checklists change is a scaling fix, not a saving today: the owner has
2 symptoms, so that form's request is 0.9 KiB against 0.7 before. The lists themselves
hold 1 procedure and 0 notes, so their paging is also insurance for the day they grow.

The payload budgets are tests: a page of rows must be no bigger at 1,500 records than at
100, and every page's first load has a byte budget about 1.5 times what it measured
(`server/test/payloadBudgets.test.js`; a probe that re-adds the whole document request to
Procedures reads 793.6 KiB against its 100 KiB budget). *Still open:* the response-time
and import-throughput budgets, which need a measured baseline on the owner's hardware
before a threshold means anything.

**N8 — Document-health report.**
*Problem it solves:* there is no way to answer "why didn't Ask find that?" Flag documents
and pages that are low-text, OCR'd, missing embeddings, failed to parse, look like a table,
or contain overprinted duplicate text. Present it as a maintenance view listing only what
needs attention.
*Why it matters:* it makes the corpus auditable, and it is the prerequisite for judging any
future extraction change. Include the already-measured overprinting artifact — 366 of
19,636 chunks across 75 documents contain a three-times-repeated phrase — as a display-only
warning on the affected quotes. No re-extraction, no re-embedding.
*Progress:* slice 1 (November 2026, PR #181) is the read-only terminal report
`npm run diagnose:document-health`. It lists documents whose stored PDF is missing, that
hold zero chunks, whose extraction failed, that needed or used OCR, or that have chunks
missing the current embedding version, as counts per problem plus JSON and CSV. Still to
do: page-level low-text and table flags, the overprinting warning, and the maintenance view
in the browser.

**N9 — Repair Planner evaluation suite.**
*Problem it solves:* the planner is the app's second AI feature, and unlike Ask it has no way
to say whether a change made it better or worse. Its own status words cannot be that measure:
one grounded claim could read as `verified`, readiness 100, `ready` for a plan whose procedure was
mostly missing (measured offline, on invented text; fixed by PL-1 below). The suite asks instead, for each fact a
plan should contain, which layer failed: task derivation, the source, retrieval, the verifier,
or the model leaving it out.
*Design:* [`docs/planner-eval-spec.md`](planner-eval-spec.md). It is measure-only (owner
decision D1 of that spec): it changes no verifier, prompt, readiness rule, classifier, or task extractor, and
it sets no live pass/fail target. Phase 3 copies Ask's capture-and-replay pattern (audit Stage
1b) without sharing its parser, so Ask's gate stays untouched. "Spec decision Dn" below means
that spec's own numbering (its section 16), not the 2026-10-18 audit's D1–D7.
*Status: in progress, tooling and facts done (November 2026). Spec decision D10b (spending controls) was confirmed on 2026-11-19 and the one-run pilot ran that day. The full baseline (6a) has not been run. D11 is decided: the owner signed off 30 more facts for S1 and S2 (Phase 4 Stage B).*

| Phase | What | State |
| --- | --- | --- |
| 1a (#175) | Importing the planner's pure tools no longer opens a database | Done |
| 1b (#176) | Pins on everything before the model runs, and `todo` rows for the measured gaps | Done |
| 2a (#177) | Scenarios, a recorder at the agent's seams, a scripted model, invented corpora | Done |
| 2b (#178) | The judge, one outcome per fact, and negative tests | Done |
| 3 (#190, #193) | A capture format and `eval:planner:replay`, after exporting the instruction text (P-2) | Done |
| 4 (#194, Stage B) | A corpus survey (`eval:planner:survey`, read-only, keyword ranking), and each golden fact confirmed against rendered PDF pages | **Done.** The owner confirmed 30 facts for S1 and S2 against the rendered pages (spec decision D11, 2026-11-19): 25 essential (4 figures, 21 steps), 5 informational. The set is now 34 facts, 27 essential. Every S1 source is the oil-change article, whose text layer repeats itself, so those facts are rated `garbled` or `flattened_table`, never clean, though each one's own phrase survives intact |
| 5 | The paid capture tool (`eval:planner:capture`, a dry run by default, with mandatory run and request limits) and the baseline report (`eval:planner:report`, with the "verified/ready plans lacking essential confirmed facts" block) | **Done**, built and tested with no paid call. Token limits and the usage tee are not built (spec decision D9) |
| 6 | The baseline run | **Pilot done** (2026-11-19, one S1 run, 11 provider requests, no critical finding; `docs/evals/planner-baseline-log.md`). Its two tool follow-ups are done: the capture tool no longer changes the snapshot, and the report says which false-rejection count is claims and which is facts. The owner's spot-check of the pilot's 8 unmatched claims is recorded (#200). 6a (S1, S2, S8 x 3) is **deferred by owner decision (2026-12-11)** until the planner changes PL-1 to PL-3 (PL-1 and PL-3 are merged; PL-2 is open) and the library cleanup are done, and then needs its own approval |

*What it has already found,* each recorded as a measurement or a `todo` row: a claim cut off
its unit passed under every claim kind (found by 2b and **fixed**, `unit_cut`, #183 and #184);
the planner accepted a drive-belt claim for a "Replace the timing belt" task, because its
task-subject check needed only one shared word, `belt` (found by 2a; **fixed**: a shared word no longer counts
when the evidence prints it only with a different modifier than the task, `subject_missing`; the same claim
filed as a procedure, and a shared modifier word such as "engine", were closed by PL-3 below); a symptom
or context sentence after the repair ("They squeal when I brake.") became an extra, sometimes
safety-critical, task in five of five briefs (spec decision D7, settled by PL-2 below); and
whether `verified` / `ready` should require a complete procedure was spec decision D6, settled by PL-1.

*PL-1, facts verified is not procedure complete (owner decision 2026-12-11; design approved
2026-12-25; **done**).* `verified` is renamed `facts_verified`; every completed plan separately reports
`procedureCompleteness: "not_confirmed"`, which is never inferred; and no plan can reach `ready`
(tools and parts are 20 points each, and a 10-point "Complete procedure confirmed" row is never
earned). *Evidence:* `server/test/plannerProcedureCompleteness.test.js` runs the measured case through
the real agent: `facts_verified`, not confirmed, 90, `almost_ready`. `eval:planner:replay` on the pilot
capture changes no verdict, status, or readiness level, because that run was already `partial` /
`almost_ready` (50); only its saved checklist notes gain the new sentence. On a capture of the
invented baseline runs recorded at `b8e9ac8`, 3 of 8 statuses go `verified` → `facts_verified` and 2
runs go `ready` (100) → `almost_ready` (90), with 0 of 17 claim verdicts changed. *Not built:* a way for
the owner to confirm completeness after reading the cited pages.

*PL-3, what may cover a task (owner decision 2026-12-25; **done**).* Two rules, both `subject_missing`: a
`procedure`, `vehicle_fact`, or `safety_instruction` carrying a figure with a unit must match its task
as a `numeric_spec` does; and when the task starts with a repair verb, the evidence must name the part
itself or two of the task's words, not just a describing word. This closes 7 of the 15 task-subject
`todo` rows (S-1, S-2.1–5, S-3). *Cost, accepted:* a neighbouring part's figure (caliper bolts under
"Replace the front brake pads") needs a quote that also names the task's part. *Evidence:* on a copy of the
2026-12-10 library backup, 404 of 509 accepted `numeric_spec` pairs are now refused and none is newly
accepted (14 invented tasks). `eval:planner:replay` on the pilot capture changes 0 of 23 verdicts, 0
statuses, and 0 readiness levels (its 1 changed draft note is PL-1's). On the synthetic capture as it
stood it changed 1 of 11 verdicts, the caliper case (`partial` → `not_found`, `almost_ready` →
`not_ready`); that invented run now quotes the heading naming the pads, and the refused form is a
test. *Left open by the same decision,* each still a `todo` row: reversed wording (S-4, 2 rows; none in
the library), synonyms (S-5, 5 rows) and heading punctuation (S-6, 1 row), both of which only refuse;
and a new row, S-7, for tool and part requirements, which are not matched because an honest "10 mm
socket" rarely names the task's part. *Not changed:* the planner's instructions to the model still
describe the task match for a `numeric_spec` only.

*PL-2, a symptom is not a repair (owner decision 2026-12-11; rule approved 2026-12-25, amended
2026-12-26; **done**).* A brief sentence that only describes a symptom or background is a suggested diagnostic action, not a
task: it cannot be cited and never counts toward coverage or the tool and part rows. Its hazard
and its difficulty count in readiness as they did when it was a task (the amendments), and it is shown
with its hazard warning on the page, in the plan text, the handoff, and the saved checklist's notes. A
sentence that asks for work, names a failed part, or is unclear stays a task. A brief that names no
repair is still searched, but its tasks are labelled suggested diagnostic actions and it always reads
`not_ready`, 0. *Evidence:* the five D7 rows in `server/test/plannerL0Pins.test.js` are ordinary tests;
`server/test/plannerSuggestedDiagnostics.test.js` covers the rest. Run offline with the repair itself
fully covered, all five briefs go `partial` → `facts_verified` and no readiness score or level changes. `eval:planner:replay` gives
the same output before and after on the synthetic capture (0 changes) and the pilot capture (0 of 23
verdicts, 0 statuses, 0 readiness levels; its 1 changed draft note is PL-1's). *Cost, accepted:* a
suggestion is not looked up in the manuals, and a real job worded only as a symptom ("The water pump is
leaking.") beside a named repair becomes one. "Change the oil. The water pump is leaking."
scores as it did before PL-2 at every skill level, acknowledged or not, except that tools and parts the
pump would have been found missing are no longer looked up (up to 20 points each; a known gap the
owner accepted 2026-12-26, `todo` rows `PL2-requirements`). *Left open:* unusual wording is still read as a task.

**N10 — Vehicle-specific library cleanup (soft archive).**
*Problem:* the library holds documents for other plants, other engines, and equipment the car does
not have, plus exact duplicates. They compete with the right pages in every Ask, planner, and
suggestion search.
*Approach:* a reversible soft archive (`docs/library-archive.md`): an archived document leaves every
evidence and active-library path, nothing is deleted, and restore is exact. Server side and the
`npm run library:archive` command, PR #211.
*Owner decision, 2026-12-01:* **the Documents-page archive interface is deferred indefinitely, until
it becomes a practical need.** The initial cleanup uses the command. The archive and restore API
endpoints stay, so the interface can be built later without server changes. No frontend work is
planned for N10.
*Order of work:*
1. finish PR #211 (the real-library `eval:answers` gate, then a squash merge) — **done**, `0e882a1`;
2. clean up the library with the command, track by track, from the audit's plans;
3. establish new evaluation baselines on the cleaned library;
4. reassess **N5** against those baselines.

*Stage 1, 2026-12-02 (done):* a verified copy-based backup first (below); migrations 008, 009, and
010 applied to the live library by app initialization; then the **138 visually verified Track 3
duplicates archived** (operation `op-20261202T075503Z-316fd778`, batch `track3-duplicates`).
The library went from 1,443 to **1,305 active documents** and from 20,447 to **7,556 active
chunks**; every chunk, embedding, and PDF is kept, all 108 retained copies are active, and the
integrity and foreign-key checks pass. Undo:
`npm run library:archive -- --restore --operation op-20261202T075503Z-316fd778 --apply`.
At the end of Stage 1, Tracks 1, 2, 4, and 5 were not archived.

*Stage 2, 2026-12-02 (done):* the Stage 1 record above was merged first (PR #213). Before
archiving: the live library was confirmed at migration 010 and exactly as Stage 1 left it; the
pre-cleanup backup was re-verified; the post-Stage-1 database was snapshotted and checksummed
(the uploads were confirmed unchanged, so the Stage 1 PDF copies still back it); and the Track 1
plan was checked against its checksummed copy: 184 documents, every one present and active, none
in any other track, every row high confidence, and **none of the 53 protected documents kept
active** (the TMC-made ABS/VSC/TRAC wiring among them) in it. Then the **184 Track 1 documents
were archived** (operation `op-20261202T081512Z-1b706b68`, batch `track1-other-variant`): pages
that print only another assembly plant ("Except TMC Made") or another engine. The library went
from 1,305 to **1,121 active documents** and from 7,556 to **7,022 active chunks**; the stored
totals are unchanged (1,443 documents, 20,447 chunks, all embedded). Verified afterwards: the
integrity and foreign-key checks pass, every PDF is byte-identical to the backup, all protected
documents are active, every archived document still opens by id, the archived set is exactly
Track 1 plus Track 3, keyword search over the 47 answer-eval questions returns no archived
document (none lost all its results), and the embedding cache holds exactly the 7,022 active
chunks. Re-checked on 2026-12-10: unchanged. Undo:
`npm run library:archive -- --restore --operation op-20261202T081512Z-1b706b68 --apply`.
Tracks 2, 4, and 5 are not archived.

*Owner decision, 2026-12-10:* **further archive operations wait for a dependable, tested backup and
restore** (the two defects below). Remaining N10 work after that, each track needing its own
approval: Track 2 (35 medium-confidence other-variant documents, still to be reviewed), Track 5 (59
documents for equipment the car does not have), and Track 4 (8 test uploads); then steps 3 and 4
above (new evaluation baselines on the cleaned library, then reassess N5).

*Confirmed defects found during Stage 1 (both fixed in the 2026-12-10 reliability phase; see the
resolution notes after them):*
- **Backup: Windows `tar` crashes on some Unicode file names.** `npm run backup` (and the
  Settings backup download and `npm run restore`, which use the same tar) fails with "tar exited
  with code 3221225477" on the real library. Reproduced with dummy files: `C:\Windows\System32\tar.exe`
  (bsdtar 3.8.9, Windows on ARM64) segfaults on a file name containing the emoji "❗️"; an em dash
  and 300-character paths are fine. Four uploaded PDFs carry "❗️" in their names (documents
  #1270–#1273). No backup of the real library had ever succeeded (`backup-status.json` never
  existed). **`npm run backup:drill` cannot catch this: its fixtures use plain ASCII names only.**
  A fix needs both a tar-independent (or tar-safe) archive path and a drill fixture with non-ASCII
  names. Until then, back up by hand: Stage 1's copy-based backup (a `VACUUM INTO` snapshot, byte
  copies of `server/uploads`, a SHA-256 manifest, and recovery notes, rehearsed on a scratch copy) is
  the method that worked.
- **PDF download returns HTTP 500 for names with characters outside Latin-1.**
  `GET /api/documents/:id/file` puts the stored file name in the `Content-Disposition` header's
  `filename="…"` as is, and Node refuses the header (`ERR_INVALID_CHAR`). Present since the first
  commit. Five documents cannot be opened in the app: #730 (an em dash in its name) and
  #1270–#1273 ("❗️"). Their PDFs are intact on disk. None was in Track 3.

*Resolution, 2026-12-10 (reliability phase, branch `claude/backup-restore-reliability`):*
- **Backup and restore no longer use any system `tar`.** Root cause, confirmed by experiment:
  Windows' `tar.exe` converts each name to the ANSI code page (1252 here) and crashes (0xC0000005)
  on any name with no mapping, emoji or not (also ✓, Cyrillic, CJK, U+FE0F); on extraction it skips
  such entries and exits 1. No `tar` option avoids it. `server/src/services/backupArchive.js` now
  writes and reads the archive itself: standard pax `.tar.gz`, UTF-8 names, readable by GNU tar,
  and it restores archives made by the earlier code (subject to the stricter name rules, which
  none of the app's own stored names can trip). The manifest now lists every file's
  SHA-256 and the documents whose PDF was already missing; the test restore and restore check
  them. Free-space checks (per drive, needs on one drive added together), a strict extraction
  allow-list (no links, sparse files, `..`, absolute paths, duplicates, two spellings of one folder
  by letter case or Unicode form, a path used as file and folder, Windows-invalid or short names,
  overwrites, and caps on entries, metadata, and manifest size), and a streamed Settings download
  that is cut off rather than truncated on failure came with it. An independent review (Codex)
  also found a restore defect older than this work: a backup whose `database/` folder held a
  `-wal` file beside the database validated with the log's rows and installed without them. A
  backup's `database/` folder must now hold exactly one file. A second review round added a
  startup check: the test restore and restore run this version's own startup steps (pending
  migrations) on a throwaway copy of the database, so a database with the right table names that
  the app cannot start on is refused instead of installed. It also brought the name rules in line
  with how NTFS compares names (`σ`/`ς`, `ABC~DE~1`, 255-character parts), made the writer
  enforce the reader's limits up front, and made a failed run remove its `.partial` only while it
  is still the same file. A third round published by a hard link that fails if the name is taken
  (a check-then-rename only on drives without hard links), refused to publish a `.partial`
  swapped after its check, counted every non-file byte against the reader's limit, and let the
  startup check follow the app's own `SEED_DEMO` setting. A fourth round also refused a `.partial`
  rewritten in place, left a file another program saves at the new name alone, stopped instead of
  renaming when a file is held open, re-checked the staged copy before a restore swaps it in, and
  allowed one restore at a time (`<DATABASE_FILE>.restore-lock`).
  Rounds five to ten tightened publishing and restore against other programs working in the
  same folders: identity checks read through `lstat` (a link no longer passes for its target),
  the restore lock is owner-only (a crashed restore's lock is reported, never taken over), each
  swap rename and rollback rename checks its destination first, a source file rewritten mid-read
  fails the backup, the live paths are resolved first (a trailing separator in `UPLOADS_DIR` put
  the staged folder inside the uploads folder; older than this work), the inside-the-uploads
  check handles names starting with two dots, and staging creates every path itself, one file at
  a time; on failure it deletes a staged file only if it created that file and the file still
  holds the backup's bytes (identity alone failed on Linux, where a file deleted and saved again
  usually gets the same inode). The remaining check-then-act windows, from a fraction of a
  millisecond to the time it takes to read one file, are listed in `docs/backup-restore.md`.
  The drill now uses emoji, em-dash, Cyrillic/CJK, and long names. Verified on an isolated copy
  of the real library: `npm run backup` (1,445 files,
  test restore passed), `npm run restore` into an empty location (all 22 table digests and all
  1,444 upload names and bytes identical to the live library), a real Settings download (verified
  the same way), and GNU tar extracting the new archive.
- **PDF downloads send an ASCII-only `Content-Disposition`** (quoted fallback plus RFC 8187
  `filename*`, `server/src/utils/contentDisposition.js`), always `Content-Type: application/pdf`
  with `nosniff`. On the isolated copy all 1,443 documents answered 200 with the exact stored bytes
  except #1 (404, below); #730 and #1270–#1273 open in the browser. A second Unicode defect turned up
  and was fixed with it: multer read upload names as Latin-1, so a new upload named "❗️TSB.pdf"
  would have been saved under a garbled name (`defParamCharset: "utf8"`). Stored files were not
  renamed.
- With both fixed, the owner's condition for further archive operations is met once this work is
  merged; each remaining track still needs its own approval.

*Status after merge (checked 2026-12-26):* the work merged as PR #214 (`b8e9ac8`). It is **built
and tested**, was **checked on an isolated copy** (above), and has been **used on the live library**:
a backup made 2026-12-11 was re-tested on 2026-12-26 and holds the same rows and files as the live
library, which has not changed since (section 0.2). Tracks 2, 5, and 4 now wait only for their own
approval.

*Known data discrepancy:* document #1's PDF (the original demo file) is missing from
`server/uploads`; the row and its chunks remain. It predates the cleanup (migration 007 reported it
too) and is unchanged by it.
*Investigated 2026-12-10:* the file never existed. Before 24 June 2026 every startup seeded a demo
document row, "Sample Maintenance Schedule" (source "Seed Data", stored name
`sample-maintenance-schedule.pdf`), and the seed never wrote a PDF for it. Commit `c7507a0` made
seeding opt-in (`SEED_DEMO`) and added a writer for the demo PDF, but only when seeding runs, so
the old row was never given its file. It holds one 88-character chunk of demo text, no symptom or
procedure links, and is active. Opening it answers 404, which is correct, and backups now name it
as a document without a PDF. Nothing was changed. Whether to archive it (it is not real manual
content) is an owner decision; `npm run demo:seed` would write the stub PDF but is not
recommended on the real library.

### The 2026-10-18 full review

A full review of the repository on 18 October 2026 reproduced wrong specifications shown as
verified in both AI features, a no-login app that any web page open in the same browser
could drive, and a restore that could delete live files while reporting that nothing had
changed. Its follow-up plan split the fixes into stages, one PR each. The owner answered its
seven decisions (D1–D7) on 19 October; D4 also answers question 5 in section 6.

*Delivered, 19–23 October 2026:*

| Stage | PR | What it did |
| --- | --- | --- |
| 1a | #147 | The audit's evidence and safety findings as tests, with the unfixed ones marked `todo`. Tests only |
| 4-D1 | #148 | Restore swaps folders by rename and reports what it actually did; stopping the server checkpoints the WAL into the `.db` file |
| 2 | #149 | The Ask verifier fails closed: a claimed number must be printed in its quote in the same unit (D1). Belongs to **N4**, which records it |
| 3 | #150 | A request gate in place of a login: an unknown `Host` gets 421, a cross-site write 403, a body that is not JSON or multipart 415, and an unhandled error JSON with no stack trace |
| D1 UI | #151 | Ask shows the figure the manual prints beside each verified claim |
| 5-E2 | #152 | Planner claims keep their meaning: negation, range, whole-clause, and task-subject checks, and whole-word inventory matching (D2). See section 2 |
| 6 | #153 | Wheel, tire, CV-axle, hub-bearing, and exhaust jobs block a Ready rating, and the defeat gate's "how does … work" exemption no longer pardons a defeat request. See **N2.5** |
| 9 | #154 | Tests never read `server/.env`; CI hardening; a time-zone-safe test; `.nvmrc` |
| 5-E1 | #155 | Planner stream frames carry no model arguments and no provider error body; searches and tool calls per turn have fixed bounds; embedding requests time out and count against the daily ceiling (D4); the defeat gate also runs inside the planner, not only at its route |
| 4-D2 | #158 | A document's extraction and its chunk rebuild save in one transaction; deleting a symptom or procedure unlinks its notes; an upload whose bytes are not a PDF is refused; and a web upload records its MD5, so the same bytes uploaded twice get a 409. Migration `007_backfill_upload_file_md5` hashes older documents (D6); a byte-identical later copy keeps no hash and is only named on the startup console, and deleting it is left to the owner |
| 1b | #159 | `npm run eval:capture` (paid) records each model reply the answer evals produce; `npm run eval:replay` (free, offline) re-verifies a capture and prints every verdict that changed. Ask only: the planner has no eval cases to capture |
| 1b injector | #205 | The `fuel-injector-resistance` answer-eval case also checks its verified claims: one must name the injector and give its range in ohms and its test temperature. Built on current `main` with an invented fixture; none of the old local branch's manual text was carried, which settles the D7 blocker |

*Delivered after 23 October, and what is still open:*

- **7, documentation truth pass. Delivered** (#160, #161). It sat under "Not delivered yet" in
  earlier versions of this list by mistake. Done in two parts, both docs-only. Part 1 (#160)
  carried the roadmap, model-prose, environment-variable, and changelog findings (3B-05,
  3B-06, 3B-12, 3B-14), with matching fixes to `CLAUDE.md`, `AGENTS.md`, `CHANGELOG.md`,
  and [`docs/environment-variables.md`](environment-variables.md). Part 2 (#161) carries the
  trust model (3B-04: a "What *verified* means" section in `README.md` and
  [`docs/architecture.md`](architecture.md), including what the request gate does and
  does not stop), the network-access docs (3B-08, re-checked against `requestGuard.js` and
  `requireLoopback`), what `not_found` means (3B-09: three causes, in `README.md`,
  [`docs/api.md`](api.md), `architecture.md`, and `docs/onboarding.md`), the Ask and
  Planner diagrams and the embedding-version wording (3B-15, 1B-15), and the rate limiter
  (1B-14: one limiter instance shared by three routes, keyed per client address). The
  audit's remaining Stage 7 findings are not re-checked here. Owner decision D5 (show
  source and filename in citations) is not met by the UI yet: Ask shows a document's
  title and falls back to its filename only when it has no title. It is item CIT-1 in
  section 0.4.
- **8, performance. Not delivered.** Measure first; nothing in it is urgent. Merged into
  PERF-1 (section 0.4) with N7's two open budgets.

### 3–6 months: make it usable at the car, and tune what the evals can now measure

**M1 — Mobile repair mode. Priority: High. Maintenance: slight increase.**
Not a native app. The existing installable web app plus a hands-busy mode: large text, one
checklist step at a time, previous/next controls, quick photo and note capture, the safety
warning, a button to the source page, and simple completion controls. Screen wake-lock is
worth including — a screen that sleeps mid-job is the most annoying thing about using a
phone under a car.

**M2 — Retrieval tuning, one measured change at a time. Priority: Medium. Maintenance: neutral.**
Only once N1 has covered its failure classes (it is still in progress) and EV-1 has set a
baseline on the cleaned library. Test in this order and keep a change only if the real evals improve:
exact-phrase and field weighting, fusion weight tuning, chunk structure, neighbour
expansion, and reranking. Record every result — including the ones that made things worse.

*Result diversity — done, August 2026, ahead of the rest of M2.* This one piece was pulled
forward because it does not need the answer evals to judge: it is measurable with a counter
rather than a quality judgment, and it fixes a defect N0 created visibility into rather than
a tuning preference. **Note the numbering:** this work is sometimes referred to as "N1", but
N1 in this document is the answer-eval set, which is untouched and still outstanding.

*What caused it:* two independent redundancies, not one. Several pages of a single document
can rank alike when a wiring-diagram title repeats on every sheet; and separately, 310 of
1,443 documents sit in 130 groups whose extracted text is byte-identical (the largest group
holds 19 documents). The duplicates were the load-bearing half — on the reported "interior
light wiring" query all 8 slots already held 8 *different* document ids, so a per-document
cap alone would not have moved a single slot. Import-time MD5 dedup cannot see these: the
PDFs differ byte for byte, which is why they were imported in the first place.
*What was built:* one deterministic post-ranking selection step (`retrievalDiversity.js`,
`RETRIEVAL_MAX_CHUNKS_PER_SOURCE`, default 3, `0` disables). It returns identical evidence
once, caps how many chunks one *logical source* may contribute, and backfills any slot the
cap frees. A logical source is a content group derived from `documents.extracted_text` — an
existing column, so no migration, no new table, and no fuzzy similarity. It runs after
fusion and after any reranking, so it only ever selects; it never reorders, and the
top-ranked chunk is provably always kept.
*Measured on the real 1,443-document corpus, 12 queries, 8 slots each, on both retrieval
paths:* distinct passages returned rose on 8 of 12 queries (keyword/fusion) and 9 of 12
(hybrid, with real embeddings) and fell on none. After the change every one of those queries
returns 8 distinct passages in its 8 slots. The top result was preserved on all 24 runs and
no query came back with fewer slots filled. `eval:retrieval` is unchanged at 12/12.
Distinct-*source* count can legitimately fall — it did, on both paths — when several
documents were each contributing the same paragraph; distinct *evidence* is the number that
must not regress, and did not. Full tables in
[`docs/evals/ask-rag-iteration-log.md`](evals/ask-rag-iteration-log.md).
*The one result that must not be overstated:* on the **hybrid** path the originally-reported
"interior light wiring" query is **unchanged** — 4 sources before and after. Inspecting the
rows shows why: they are four different documents, and the two diagrams contribute exactly
three sheets each, which is *at* the cap rather than over it, and is three different pages of
the correct diagram rather than repetition. Distinct evidence there was already 8 of 8. The
same query on the keyword path was a genuinely different failure (8 documents, 4 duplicate
groups, only 4 distinct texts) and is fixed, 4 → 8. Lowering the cap to 2 would take the
hybrid case to 6 sources, at the price of the third sheet of each diagram; whether that helps
an answer is not answerable with a counter, and is exactly what **N1**'s verified answer evals
are for. The default stays at 3 and both settings are pinned by tests.
*What is deliberately still open:* near-duplicate (as opposed to byte-identical) documents
are not detected and are not planned — three of the brake-bleeding documents are near-copies
that this safeguard correctly leaves alone. The cap is a fixed 3 rather than a value derived
from the answer evals, which is the right ordering: tuning it is an N1-then-M2 question. The
remaining M2 items above are untouched.

**M3 — Corpus re-processing path. Priority: Medium. Maintenance: slight increase.**
*Problem it solves:* M2 proposes changing chunk structure, and N8 will identify documents
worth re-extracting, but there is no supported way to rebuild chunks and embeddings in bulk
with progress and resume. This was on the V1 roadmap, was dropped between roadmap versions,
and is a prerequisite for two items above rather than a nice-to-have.

**M4 — Incremental typecheck strictness. Reclassified 2026-12-11 as a standing rule (section 7), not a roadmap item.**
Carried forward from the V1 roadmap. Chip away at `strictNullChecks` file by file. Not a
project — a thing to do when a file is being touched anyway. Do not flip full `strict` on
wholesale.

### 6–12 months: diagnostics, but only if the records earn it

**L1 — Trouble-code capture, smallest version first. Priority: Medium. Maintenance: slight increase.**
Start with a searchable trouble-code field on a symptom or repair record, and make codes
findable against the document library. That is a field and a search path. Only if that
proves genuinely useful, consider a fuller diagnostic record with freeze-frame values and
selected live data — manual entry or paste first. A live scanner adapter is not on this
roadmap: owner decision 2026-12-11, a physical OBD-II reader is deferred and manual entry is
enough. Priority under section 0: **P4**.

**L2 — Expand image assistance carefully. Priority: Medium. Maintenance: slight increase.**
Ask AI can already include one saved photo. Widen it toward identifying a visible part,
reading a label or part number, or describing where a leak is — as observation that helps
you search. Specifications and safety-critical conclusions must keep coming from verified
document evidence. Never present a conclusion drawn from a photo as authoritative.

### Later — not planned, each with the condition that would change that

These are deliberately not scheduled. Each has a trigger; until the trigger fires, doing
the work is speculation.

| Item | Trigger that would put it on the roadmap |
| --- | --- |
| Local speech-to-text | Mobile repair mode ships, gets used, and typing is measurably the bottleneck |
| A local or offline answer model | Cloud access, cost, or privacy becomes an actual problem *and* a local model passes the same eval and refusal gates |
| Multi-vehicle support | A second vehicle actually exists and needs to be in the app. Until then (owner decision 2026-12-11), avoid single-vehicle shortcuts that are not needed: keep `vehicle_id` foreign keys and keep vehicle lookups in `vehicleService.js` |
| Live diagnostic adapter (physical OBD-II reader) | Manual trouble-code records prove valuable first. Deferred by owner decision 2026-12-11 |
| Google Cloud deployment ([`docs/gcp-deployment.md`](gcp-deployment.md), dormant) | A demonstrated requirement the local, loopback-by-default app cannot meet. Deferred by owner decision 2026-12-11 |
| A vector database | Measured retrieval latency or corpus growth exceeds a written budget |
| OpenAI Agents SDK or LangGraph | The planner grows many tools, resumable runs, or multiple human approvals |
| A Documents-page archive interface (**N10**) | Archiving or restoring through `npm run library:archive` becomes a practical burden. The API endpoints it would use already exist |

## 5. Deliberately avoided

Not "later" — chosen against, because they would make this a different and worse product.

- **Cloud sync and user accounts.** Changes identity, authorization, encryption, backups,
  conflict resolution, hosting cost, and privacy all at once, in exchange for nothing a
  single owner on one machine needs.
- **Multi-user or collaboration features.** A different product category.
- **Shop management** — customers, estimates, invoices, payments, scheduling, CRM.
- **General-purpose chat.** It removes the source-grounding constraint that makes the
  answers worth trusting.
- **Blending web search results into the document evidence pipeline.** Owner documents and
  web claims have different provenance and must not be mixed invisibly.
- **A native mobile app**, until the web app hits a limitation that actually blocks a job.
- **Public exposure of the app on the internet.** There is no login. Loopback by default
  stays; `NETWORK_MODE` on a trusted network is the opt-in, and that is the end of it.
- **Adding a model where ordinary code works.** The deterministic pieces — the planner's
  tools, the verifier, the safety classifier, the keyword search — are deterministic on
  purpose.

## 6. Decisions needed from the owner

These block or reshape items above and cannot be answered from the repository.

1. ~~**Where does mileage live?**~~ **Answered by N3.1 and shipped:** one reading per
   repair record, and **no** `vehicles.current_odometer`. A reading is a historical fact; a
   "current" odometer is a derived maximum, and storing both would create two writable
   sources of truth for one number. Left here as the record of the decision, not as an open
   question.
2. ~~**Is a second vehicle ever likely?**~~ **Decided 2026-12-11:** the app stays focused on
   the owner's 2009 Corolla; multi-vehicle support is deferred, but new work should not add
   single-vehicle restrictions it does not need (section 0.6, decision 1).
3. ~~**Do you want to plug in an OBD-II reader eventually?**~~ **Decided 2026-12-11:** a
   physical reader is deferred; manual trouble-code entry is enough, so L1 stays small.
4. ~~**The reranker: measure it, or delete it now?**~~ **Decided 2026-12-11:** measure its
   contribution first (N6-R, paid, after EV-1), then recommend keeping or deleting it.
5. ~~**Is the daily spend ceiling wanted?**~~ **Answered by owner decision D4 (19 October
   2026):** yes, keep it on. `AI_DAILY_CALL_LIMIT` defaults to 500 provider requests a day
   per server process (`server/src/config.js`), and since PR #155 embedding requests count
   toward it as well as Responses calls. D4 adds a monthly limit, which the owner sets on
   the OpenAI project in OpenAI's own dashboard. `0` still disables the ceiling, and the
   counter keeps counting either way, so Settings → AI can show "AI calls today". Left here
   as the record of the decision, not as an open question.
6. ~~**Is the intended Google Cloud deployment still intended?**~~ **Decided 2026-12-11:**
   deferred until a demonstrated requirement exists, and
   [`docs/gcp-deployment.md`](gcp-deployment.md) is marked dormant. The V1 roadmap's
   top "next work" item was hardening that path; it is deliberately not carried forward
   here, because local-first and loopback-by-default is now a settled decision rather than
   an interim state.
7. **Spending controls for the planner baseline (spec decision D10b). Confirmed 2026-11-19.**
   The owner confirmed the dedicated project's hard limit is in force, and the one-run pilot
   ran that day. Each later paid session is still approved on its own.
8. **Essential steps for the first two planner scenarios (spec decision D11). Decided
   2026-11-19.** The owner confirmed 30 facts for S1 and S2 against the rendered PDF pages
   and signed off which are essential (Phase 4 Stage B). Covering them is still not proof that
   a plan is complete.
9. **When to apply the N5 scope backfill to the live library.** The command is
   `npm run backfill:applicability -- --apply`; stop the app and take a backup first. Nothing
   reads the scope yet, so no feature waits on it, but **N5**'s P3 measurements do.
   *Checked 2026-12-11 (read-only dry run):* **not applied**; 0 of 20,447 chunks are tagged.
   Applying it still needs separate authorization. Recommended timing: after N5 P3 merges, at
   the tagger version it ships (#210 moves to `scope-v2`, which would ignore `scope-v1` rows),
   and after a backup made since the last library change (N5-BF in section 0.4).
10. **New decisions recorded 2026-12-11 and 2026-12-25**, and the ones still open, are in sections 0.6 and 0.8.

## 7. Standing rules this project already earned

Not new work — the decision-making habits that produced the current state, written down so
they survive.

- **Measure before adding sophistication.** A PDF reading-order algorithm was built, tested
  against the real corpus, found to corrupt tables, and reverted. A relevance floor was
  built, measured, and left switched off because it provably dropped nothing. Keep doing
  this.
- **A synthetic test that passes proves less than one read-only diff against real
  documents.** That is what caught the reading-order defect.
- **Fail closed.** Half a repair procedure reads exactly like a whole one.
- **Pin model versions.** A floating alias makes a regression indistinguishable from a
  model update.
- **Refusal beats a confident wrong answer** for anything with a number in it.
- **Tighten typecheck strictness as files are touched** (formerly roadmap item M4). Chip away at
  `strictNullChecks` file by file; never flip full `strict` on wholesale.
- **A merge is not completion.** Say which of the five levels in section 0.1 a change has
  reached, and confirm live-library state with a read-only check rather than from a session's
  notes.

## 8. Document history

| Document | What it is | Status |
| --- | --- | --- |
| `docs/roadmap.md` (this file) | Current plan, August 2026 → August 2027 | **Current** |
| [`docs/archive/strategy-review-2026-08.pdf`](archive/strategy-review-2026-08.pdf) | August 2026 strategy and architecture review; the source this roadmap was derived from | Historical |
| [`docs/archive/roadmap-v1.md`](archive/roadmap-v1.md) | The V1 baseline and next-work document, maintained from the first commit until August 2026 | Historical |
| [`docs/archive/project-health-report-2026-06-20.docx`](archive/project-health-report-2026-06-20.docx) | 20 June 2026 read-only audit with a prioritized P0–P3 fix list; not a forward plan despite its original filename. Its findings shipped in PRs #60 and #61 | Historical |
