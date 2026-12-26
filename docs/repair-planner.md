# Repair Planner Agent

The Repair Planner turns a rough, free-text repair brief for the 2009 Toyota
Corolla into an actionable plan: a prioritized narrative, a readiness score, an
owner checklist, and handoff drafts. It streams its progress (tool calls, not
model text) to the browser as it works; the narrative itself arrives whole in
the final `done` frame, rendered server-side from verified claims. A brief too
vague to plan fails outright with `no_canonical_task` rather than prompting the
owner with follow-up questions.

It is the agent-shaped sibling of Ask AI: where Ask AI
answers one question from PDF chunks, the Repair Planner runs a multi-step
tool-calling loop and assembles structured artifacts.

## Why it is built this way

This repo deliberately avoids heavy dependencies — `aiAnswerService.js` already
calls the OpenAI Responses API directly with `fetch` and uses dependency
injection for testability. The Repair Planner follows the same conventions
instead of pulling in a separate agents framework:

- The same tool-calling loop, deterministic tools, and streamed deltas an agent
  SDK would give us, implemented in ~3 small modules.
- Every external dependency (the model client, the document retriever) is
  injectable, so the whole pipeline is testable with Node's built-in test runner
  and no live API key.

## File map

| File | Responsibility |
| --- | --- |
| `server/src/services/agent/repairTools.js` | Deterministic tools + JSON schemas + tool registry |
| `server/src/services/agent/openAiResponsesClient.js` | Streaming Responses API client (`stream: true`, SSE parsing) — the only key-dependent piece |
| `server/src/services/agent/repairPlannerAgent.js` | The tool-calling loop; emits ordered events |
| `server/src/services/agent/tracing.js` | Lightweight span tracer (observability hook) |
| `server/src/services/agent/planRunStore.js` | In-memory, bounded, TTL'd store for readiness inputs (`planRunId`) and checklist drafts (`checklistDraftId`) |
| `server/src/services/agent/plannerChecklistDraft.js` | Builds the checklist a completed run can be saved as |
| `server/src/routes/repairPlan.js` | `POST /api/repair-plan` Server-Sent-Events route |
| `server/src/routes/repairChecklists.js` | Checklist CRUD **and** `POST /api/repair-checklists/from-planner` |
| `client/src/pages/RepairPlannerPage.jsx` | Frontend form + live stream consumer + result cards |

## Tools

Each tool is a plain, deterministic function with a JSON schema so the model
knows how to call it. Keeping the executors deterministic means the structured
artifacts the UI renders never depend on model randomness.

| Tool | What it does |
| --- | --- |
| `extract_repair_tasks` | Returns the canonical, server-derived task list. Takes **no arguments** |
| `search_repair_docs` | Retrieves relevant chunks from uploaded PDFs (reuses `chunkRetrievalService`). Requires a canonical `taskId`. `limit` defaults to 4 and is 1–8 (`MAX_SEARCH_RESULTS`): declared in the schema, and clamped in code by `clampSearchLimit` whatever the model sends |
| `check_repair_readiness` | Skill and safety picture for the canonical tasks. Takes **no arguments** |
| `build_owner_checklist` | Produces a prioritized checklist with DIY vs professional-shop assignment. Takes **no arguments** |
| `draft_handoff_notes` | Drafts channel-specific copy: a parts shopping list, a mechanic handoff, and a maintenance-log entry |
| `finalize_repair_plan` | Submits the finished plan as atomic, individually-cited claims. Required before a run can complete |

### Suggested diagnostic actions

A sentence in the brief that only describes a symptom ("They squeal when I
brake.") or background ("It is due and I have the jack stands out already.") is
not a repair. `extractRepairTasks` returns it in `suggestedDiagnostics`, apart
from `tasks` (roadmap PL-2, settling decision D7 of `planner-eval-spec.md`).

**The rule.** A sentence moves only when every clause is a symptom, background,
or a "when I…" condition, and none asks for work or names a failed part (worn,
dead, broken, …). Anything else stays a repair task:

| Brief | Result |
| --- | --- |
| "Replace the front brake pads. They squeal when I brake." | One task, one suggestion |
| "Replace the pads because they squeal." | One task |
| "The brakes squeal and need new pads." | One task |
| "The brake pads are worn out." | One task |
| "The brakes grind. They need replacing." | The first sentence stays a task: a sentence that points back ("it", "that", "both") without naming a part, or a request too short to be a task itself, keeps every symptom sentence in the brief a task |

**What a suggestion does.** It has no task id, so no claim can attach to one, and
it never enters coverage, the evidence status, or the skill, tool, and part rows.
**Its hazard counts exactly as a task's does** (owner decision, 2026-12-26): the
safety row stays unearned and `ready` stays blocked until it is acknowledged. It is shown under "Suggested diagnostic actions" on the page and
in the plan text, the mechanic handoff, and the saved checklist's notes (never
as an item), each time with its hazard warning. Readiness adds one line saying
it was not planned.

**A brief that names no repair** keeps its symptom sentences as tasks, so the
manuals are still searched. Each carries `suggestedDiagnostic: true` and is
labelled "Suggested diagnostic action: …". Readiness is always 0 and
`not_ready`; hazards still need acknowledging.

**Known limits.** The rule is a word list. A suggestion is not looked up in the
manuals. A real job worded only as a symptom ("The water pump is leaking.")
beside a named repair becomes a suggestion, so its difficulty and its own tools
and parts stop counting. For "Change the oil. The water pump is leaking." a
beginner gains the 30 skill points (40 → 70 unacknowledged, 60 → 90
acknowledged, so `not_ready` can become `almost_ready`), and up to 20 points each
for tools and parts if the pump's own had been found and were missing. `ready`
stays unreachable. Both are `todo` rows (`PL2-skill`, `PL2-requirements`) in
`plannerSuggestedDiagnostics.test.js`, awaiting the owner. In the other direction, unusual wording ("I bought the brake pads last
week.") is still a task. Naming the work ("Diagnose the brake squeal") always
makes it one.

### Trust boundary

No model-facing schema exposes `brief`, `tasks`, `skillLevel`, `availableTools`,
`availableParts`, or `ackSafety`. Those are owner facts: the server builds a
frozen trusted context from the request, derives canonical tasks from the
trusted brief before the loop starts, and the executors read that context
instead of the model's arguments. Arguments attempting to set them are ignored.
Safety acknowledgment is always `false` during generation — no model-facing
schema can set it, so a generated plan is never pre-acknowledged and
safety-critical work starts as `Shop Recommended`.

### Safety acknowledgment

The readiness rubric charges 20 points for "Safety-critical work acknowledged"
and the owner supplies it **after** reading the plan. Acknowledging earns those
points and moves the checklist off `Shop Recommended`; it does not make a plan
`ready`, because it says nothing about missing steps (see
[Procedure completeness](#procedure-completeness)):

- A completed run whose readiness is `safetyCritical` is recorded in
  `planRunStore.js` (in memory, bounded, TTL'd — never SQLite) and its
  `runId` ships to the browser as `artifacts.planRunId`. A plan with no
  safety-critical work gets no run id and never shows the control.
- `POST /api/repair-plan/:runId/safety-acknowledgment` takes `{ acknowledged:
  boolean }` and **nothing else**. Tasks, suggested diagnostic actions, skill
  level, requirement groups, and evidence status all come back out of the server's own record, and
  `checkRepairReadiness` / `buildOwnerChecklist` re-run over them. A client
  cannot re-label brake work as non-critical, hand itself satisfied requirement
  groups, or raise its skill level to buy points.
- The route is outside the shared AI rate-limit window: it makes no model call,
  so ticking a box must not spend the budget shared with `/api/ask`.
- The acknowledgment is not persisted. It belongs to one generated plan: a new
  run mints a new id, and Clear, a regenerated plan, or a failed stream drops it
  with the run it belonged to.
- `RepairPlannerPage.jsx` renders the checkbox inside the readiness card,
  `aria-describedby` the rubric row it unlocks plus a statement that
  acknowledging does not mean the repair is safe, correct, or suited to the
  owner's skill. The checked state shown is the one the server scored, never a
  local guess.

### Saving a plan as a repair checklist

A finished plan is a good starting point for a checklist the owner actually
works from, so **every** completed run — `facts_verified`, `partial`, and `not_found`
alike — can be saved as one. The mechanism is the same trust boundary as the
acknowledgment above, for the same reason: a saved checklist is a **durable
SQLite record**, and if its text arrived from the browser then a tampered
request could write an invented torque figure into permanent storage wearing the
planner's authority.

- When a run completes, `plannerChecklistDraft.js` builds the checklist from
  validated output only and `planRunStore.js` holds it under a
  `checklistDraftId`. The browser gets `artifacts.checklistDraft` to **preview**
  and `artifacts.checklistDraftId` to save it by.
- `checklistDraftId` is **separate from `planRunId`**. They authorize different
  things and are minted under different conditions: only a safety-critical plan
  has anything to acknowledge, while every completed plan is saveable. One id
  doing both jobs would leave non-safety-critical plans unsaveable.
- `POST /api/repair-checklists/from-planner` takes `{ checklistDraftId }` and
  nothing else. Task text, claims, warnings, evidence, and a `sources` array in
  the body are ignored. Keeping that boundary was a design constraint of N3.2:
  the browser must not become the authority for which document backed a repair.
- **In the draft:** a `planned` checklist titled from the canonical tasks, one
  normal item per high-level task, and notes carrying the accepted claims with
  their document and page, the verified tool/part requirements, and the safety
  warnings for those tasks. A `not_found` run saves the tasks and warnings plus
  an explicit notice that nothing was verified — an honest empty result is still
  worth keeping.
- **Every draft** also says `Procedure completeness: not confirmed`, whatever the
  evidence status, because the saved checklist outlives the page that said so.
- **Also in the draft since N3.2:** `sources`, the *structured* twin of those
  citations — `documentId` + `documentTitle` snapshot + `pageNumber`, deduplicated
  first-seen. The prose citation stays; this is what a query can follow. It is
  written to `repair_checklist_documents` in the same transaction as the
  checklist and its items, and is later copied into a `repair_history` record by
  `POST /api/repair-checklists/:id/complete`. See `docs/api.md`.
- **Never durable provenance:** `sourceId` values (`S1`, `S2`, …), chunk ids,
  embedding ids, and the plan run id. Source ids are run-scoped, chunk rows are
  rebuilt on re-extraction, and the run expires in hours — none of the three can
  be resolved by someone reading the repair history weeks later.
- **Never in the draft:** model prose, the run's gaps, the placeholder
  owner-checklist steps, the handoff drafts, the readiness score or
  acknowledgment state, and every rejected claim. `plannerChecklistSave.test.js`
  asserts each of these against the database, not against the draft object.
- The checklist and all its items are written in **one transaction**: a plan is
  never saved as a titled checklist with half its tasks missing, which would
  look finished while silently dropping work.
- Saving the same draft twice returns the checklist it already became rather
  than creating a duplicate; the page also disables the button while the request
  is in flight and after it succeeds.
- Drafts expire with the run store (bounded, six hours, never SQLite). An
  unknown or expired id is a 404 whose message tells the owner to build the plan
  again. The saved checklist itself is permanent and unaffected.
- The result is an **ordinary** checklist — editable, deletable, with no stored
  link back to the plan. There is no migration and no planner-to-checklist
  relationship. The saved statements are reference notes, not check-off repair
  instructions.

### Canonical tasks

Tasks come from the brief, split on sentence punctuation **and** on coordinating
conjunctions — but only when both sides independently carry their own action
verb and object, so object lists ("pads, rotors, and calipers") and procedure
steps ("lift the car and support it on stands") stay one task. A fragment kept
whole despite a conjunction is marked `compound` with its `clauses`, and the
evidence contract then requires a claim per clause. Titles are deduplicated, and
a brief too vague to yield a task fails the run with `no_canonical_task` rather
than becoming a task named after the brief.

### Evidence contract

`finalize_repair_plan` takes `claims[]`, each with a `taskId`, a `kind`, the
`claim` text, a `sourceId` (`S1`, `S2`, … assigned run-wide, so one chunk can
support two tasks), and a verbatim `evidenceQuote`. Claims for a `compound` task
also carry a `clauseIndex`. `required_tool` / `required_part` add an `itemName`.

`server/src/services/agent/repairPlanEvidenceContract.js` then checks, in order:

1. the quote appears, on word and number boundaries, in the text the model was
   shown (`quote_not_in_source`);
2. the claim appears word-for-word inside its own quote (`claim_not_in_quote`);
3. where the claim sits (audit 1A-05, owner decision D2) — read in the
   **source**, so trimming the quote too does not get around it:
   - no "not", "no", "never", "without", "cannot", or "n't" in the three words
     before the claim within its clause (`negation_dropped`);
   - no cut through a range or a signed value: "14.8 V" from "13.2 to 14.8 V",
     "37 °C" from "-37 °C" (`range_cut`);
   - a `numeric_spec` or `safety_instruction` must be a whole clause of its
     quote, from one `.` `;` `:` `!` `?` or `|` boundary to the next
     (`not_whole_clause`). Other kinds may be any part of the quote that passes
     the other rules here;
   - no figure cut off its unit, or off part of it: "torque to 37" from
     "torque to 37 N·m", "377 kgf" from "377 kgf·cm", "an additional 90" from
     "an additional 90°" (`unit_cut`). This holds for every kind. Before it, a
     claim and quote both trimmed before the unit passed under any kind: the
     quote was "whole", and a bare 37 is "printed in it". Units are the ones
     the specification reader knows (`specNumberSpans` in
     `askEvidenceContract.js`), the ends of a range ("13.2 to 14.8" from
     "13.2 to 14.8 V"), and a planner-only list Ask does not read
     (`PLANNER_ONLY_UNIT_REGEX`): seconds/sec, minutes/min, hours/hr, g, kg,
     grams, cc, cm3, mmHg, inHg, watts/W, and a multi-letter unit in brackets
     right after the figure ("39 (N*m)"). The list is planner-only because
     adding it to Ask's `UNIT_PATTERN` would change D1 number matching for
     every Ask answer. A false match can only reject: a step label read as a
     current ("STEP 10 A") or a pin label read as watts ("TC 3 W BATT") can
     reject an honest claim ending on that number, the safe direction. Units
     in neither list are still not seen;
   - no figure stated without a unit its source prints apart from it, in the
     figure's own sentence, in a column-header shape — in brackets
     ("Tightening torque (N*m): drain plug 37"; not "(A)" or "(L)"), two or
     more units side by side, or alone in the next cell ("Drain plug | 37 |
     N*m")
     (`unit_not_stated`). The claim's span must cover one of those printed
     units: "drain plug 37" is rejected under every kind, "Tightening torque
     (N*m): drain plug 37" and "Drain plug | 37 | N*m" verify. The figures are
     read by `unitApartFigures` (shared with Ask's `unit_missing`), which does
     not count references ("terminal 2", "pin 3", a lone "(10)") or counts
     ("the 4 bolts", "4 clips") as table figures. Not seen: a header unit in
     another sentence, a lone unbracketed header word, and a one-letter
     header not in brackets. A claim covering several columns' units is
     accepted when it covers any of them, so it does not check which column a
     figure sits under. Measured on the 2026-11-16 snapshot (20,447 chunks)
     against `6c8f4f0`, every clause-sized fragment of a sentence quoting
     itself: 51 of 95,044 per kind newly rejected, 48 of them torque-table
     rows or a "(mm)" table dropping their header unit, 3 scanned wiring-
     diagram text (`docs/evals/ask-rag-iteration-log.md`);
4. every number in the claim is printed in the quote (`unsupported_number`);
5. the claim names what it is about (audit 1A-06/1B-01, `subject_missing`):
   - any claim carrying a figure, and every `numeric_spec`, must contain a word
     that is not a unit, a function word, a repair verb, a position, or
     "torque" — so a bare "37 N*m" never counts toward coverage;
   - a `numeric_spec`, and any other statement carrying a figure with a unit
     (`procedure`, `vehicle_fact`, `safety_instruction`), must also match its
     **task** (the clause its `clauseIndex` names, for a compound task), in the
     claim or in its quote. Until roadmap PL-3 only a `numeric_spec` was
     matched, so a drive-belt interval filed as a procedure covered "Replace
     the timing belt". A unit is one either list above reads, time included;
     "Remove the 2 bolts" has none and is not matched. Ask's subject guard
     could not do this: a planner claim is a verbatim fragment of its quote,
     so its part is always "in the quote";
   - **when the task starts with a repair verb** (replace, change, inspect, …),
     what follows is a part, so the claim or quote must name it: by the last
     word of one of the task's phrases ("oil" for "engine oil"), or by two of
     its words ("Oil pan drain plug" for "oil drain plug gasket"). "Engine
     coolant capacity …" no longer matches "Change the engine oil". The verb
     itself never counts;
   - **any other title** is the owner's free text ("Front brakes squeak"), whose
     last word need not be a part, so one shared word is enough;
   - a shared word does not count when the task names it with a modifier and
     the evidence prints it only with a different one (roadmap N9): "drive
     belt" is not grounded for "Replace the timing belt", nor "drive belt
     tensioner" for "timing belt tensioner". A word printed bare ("Oil pan
     drain plug" for "Change the engine oil") or named bare by the task
     ("Replace the belt") still counts. The modifier is only the subject word
     printed right before it;
   - **the cost, accepted by the owner (PL-3, 2026-12-25):** a neighbouring
     part's honest figure is refused unless its quote also names the task's
     part. "Tighten the brake caliper bracket bolts to …" does not cover
     "Replace the front brake pads" on its own, because the words alone cannot
     tell it from "Brake pedal free play 3 mm"; likewise a general wait ("Wait
     90 seconds …"). The figure is hidden and the statement becomes a gap.
     Measured on a copy of the 2026-12-10 library backup (active documents,
     1,183 sentences printing a figure with a unit, each quoting itself, against
     14 invented task titles): 404 of the 509 `numeric_spec` pairs accepted
     before are refused and none is newly accepted; every refusal sampled was
     about another part or a general test condition;
   - what the task check still cannot see. Each is a `todo` row in
     `repairPlanEvidenceContract.test.js` that the owner decided to leave open
     (2026-12-25):
     - **a tool or part requirement is not matched to its task**, so an off-task
       figure filed as a `required_part` still covers it. Matching would refuse
       honest requirements such as "Use a 10 mm socket", which rarely name the
       task's part;
     - reversed or separated wording ("Belt, drive", "drive V-belt"): neither
       shape was found in the library (2026-11-27), so this one is theoretical;
     - **the safe direction:** an owner's word that differs from the manual's
       rejects an honest spec. The manuals say "V-ribbed belt" or "drive belt",
       never "serpentine belt"; likewise "transmission" vs "transaxle" fluid
       and "wheel" vs "hub" bearing. A fix needs a synonym list to maintain;
     - **the safe direction:** punctuation is not a boundary, so a heading word
       before a colon ("LUBRICATION: OIL") reads as the part's modifier and
       rejects an honest oil spec (24 such headings, 9 documents);
   - and, with no row: a task worded as a symptom keeps the one-shared-word
     rule, and in a title with several phrases ("Replace the belt on the
     engine") any one of them is enough;
6. a `required_tool` / `required_part` `itemName` is at least two words or
   four letters (`item_name_too_short`) and appears in the claim as whole
   words (`item_not_in_claim`).

Anything that fails becomes a **gap** with its numbers redacted — reprinting an
unverified torque value inside a warning still puts it in front of the owner.
Structural problems are handed back for at most **two** corrections before the
run fails.

What these checks prove is where a statement came from, and that its value,
negation, and part survived the copy. They do **not** prove it is the whole
step or the right one: the whole-clause rule is measured against the quote, so
a quote that itself stops mid-sentence can leave out a trailing qualifier ("at
2,000 rpm"); a comma is not a boundary, so a later stage ("then a further 90°")
is not tied to the first; extracted tables carry no separators between rows, so
a table value is a whole clause only when its quote is that one row (the model
is told to quote it that way); and part matching is lexical, so it can reject an
honest claim whose quote does not repeat the task's wording, and cannot tell
two parts apart when both print the task's part word.

| Status | Meaning |
| --- | --- |
| `facts_verified` | Every canonical task is covered, every displayed claim passed, and both requirement groups resolved |
| `partial` | At least one accepted claim, but some task, clause, or requirement is unresolved |
| `not_found` | No technical claim was accepted. An empty `claims` array can only ever be this |

`facts_verified` describes **this run's statements**, not the manuals or the
repair: every displayed statement passed the checks. One accepted statement per
task is enough to earn it, so it is never read as "the procedure is complete".
It was called `verified` until roadmap PL-1; captures recorded before then still
hold the old word, and the baseline report and judge read both.

### Procedure completeness

Every completed run also carries `procedureCompleteness`, separate from the
evidence status, and its value is always `not_confirmed` (roadmap PL-1, settling
decision D6 of `planner-eval-spec.md`). The checks above prove that a statement
is printed on a page. They cannot see a step that was left out, so completeness
is never inferred from claim counts, task coverage, or step numbers.

- The page shows it beside the evidence status, on every plan: `Procedure not
  confirmed`, with "The app cannot tell whether any steps are missing, so read
  the full procedure in your manuals before starting."
- `checkRepairReadiness` reaches `ready` only when it is passed exactly
  `"confirmed"`. Nothing in the app can pass that, so **no plan reads `ready`
  today**. The acknowledgment route ignores it in a request body.
- The measured case that prompted this (one procedure step of four, plus grounded
  "no tools" and "no parts" statements) used to read `verified`, 100, `ready`. It
  now reads `facts_verified`, `not_confirmed`, 90, `almost_ready`
  (`server/test/plannerProcedureCompleteness.test.js`).

A control for an owner who has read the cited pages to confirm completeness is a
possible later step. It is not built.

### Readiness rubric

| Item | Points | Met when |
| --- | --- | --- |
| Required tools verified and on hand | 20 | Every verified `required_tool` name is owned per the inventory rule below, or a cited procedure states none are required |
| Required parts verified and on hand | 20 | Same rule for `required_part` |
| Skill matches difficulty | 30 | Canonical tasks exist and none is rated above the stated skill level |
| Safety-critical work acknowledged | 20 | Canonical tasks exist and none is safety-critical (acknowledgment is server-owned `false`) |
| Complete procedure confirmed | 10 | Never today: nothing in the app can confirm it (see above) |

Score ≥ 80 → `ready`, ≥ 50 → `almost_ready`, otherwise `not_ready`, with hard
caps: `not_found` → `not_ready`; `partial` → at most `almost_ready`;
unacknowledged safety-critical work → at most `almost_ready`; procedure not
confirmed (every plan today) → at most `almost_ready`; no canonical task, or
only suggested diagnostic actions → 0 / `not_ready`.

Inventory matching is whole-word, with no fuzzy or embedding guesses, because a
wrongly-awarded point tells an owner they are ready for a brake job they cannot
finish (audit 1A-07; until then it was a raw substring test). Both the
requirement name and each inventory entry go through one normalizer
(`normalizeRequirementName`: lowercase, hyphens and punctuation to spaces,
parenthetical asides dropped, "n't" to "not", "&" to "and"). An entry owns an
item when the item's words appear whole and **end** a name in it — "3-ton floor
jack" owns a jack, but "jack stands" does not, nor does "110 mm wrench" own a
"10 mm wrench" — though a joiner (`and`, `or`, `plus`, `with`, `but`) may
follow, so "jack and jack stands" owns both. An entry with an absence word
before the item ("no torque wrench", "don't have a jack", "need brake pads")
counts as absent; "No. 2 Phillips" is a size, not a negation. This fails
closed: "torque wrench 1/2 drive" does not own a torque wrench (an aside in
parentheses would). `none`, `n/a`, `unknown`, and `not sure` are treated as an
empty inventory. An empty requirement list never means "none
required"; only a grounded `no_required_tools` / `no_required_parts` claim does.

## Streaming protocol

`POST /api/repair-plan` responds with `text/event-stream`. Each agent event is
one `data: <json>\n\n` frame. Event types:

| `type` | Meaning |
| --- | --- |
| `status` | Human-readable progress message |
| `tool_call` | The model asked to run a tool (`name`, `turn`, and `taskId` / `claimCount` where they apply — never its arguments) |
| `tool_result` | A tool finished (`name`, `summary`) |
| `trace` | A finished tracing span (observability) |
| `ai_not_configured` | No `OPENAI_API_KEY` is set; the run stops gracefully |
| `error` | The run failed (`code`, `reason`, fixed `message`) |
| `done` | Final event with `status`, `evidenceStatus`, `procedureCompleteness`, the server-rendered `text`, and assembled `artifacts` (including `checklistDraft` / `checklistDraftId`, and `planRunId` when the plan is safety-critical) |

`text_delta` remains in the documented protocol but **the planner no longer
emits it**. Model prose is discarded, including prose emitted before a tool
call: the plan the owner reads is rendered by the server from validated claims.
`status`, `tool_call`, `tool_result`, and `trace` still stream, so a run is not
silent.

### What a tool frame may carry

**No frame carries a model argument.** `tool_call` used to forward the model's
raw `arguments`, so every claim submitted to `finalize_repair_plan` — including
the ones the evidence contract then rejected — reached the activity log looking
like part of the plan (audit 1A-15). The frame is now built from an allow-list
in `describeToolCall`:

```jsonc
{ "type": "tool_call", "name": "search_repair_docs", "turn": 1, "taskId": 1 }
{ "type": "tool_call", "name": "finalize_repair_plan", "turn": 2, "claimCount": 5 }
```

- `name` is one of the tools in `repairToolSchemas`. A function name the
  planner never offered is model text too, so it arrives as `unknown_tool`.
- `turn` is the 1-based model turn, counted by the server.
- `taskId` appears on a search only when it names a canonical task; an
  invented id is dropped, not coerced.
- `claimCount` appears on the finalizer: how many claims were submitted, before
  verification. The verified count is in `done.artifacts.evidence`.

The same rule covers the other frames. A search's `tool_result` summary names
the canonical task (`Retrieved 3 passages for "Replace the front brake pads".`)
rather than the model's query, error summaries never echo the value that was
rejected, and trace spans carry the same sanitized tool name. The
model still receives its full arguments and tool outputs; only the browser
copy is narrowed. `server/test/plannerSseLeak.test.js` asserts that a rejected
claim's value, and a marker planted in a query, an invalid task id, and an
invented tool name, appear in no frame at all.

Request body: `{ brief, skillLevel, availableTools, availableParts, constraints }`.
Only `brief` is required.

### Disconnect handling

The agent should be cancelled when the browser actually goes away, but **not**
when the request body simply finishes being read. The route therefore wires its
`AbortController` to the **response** stream's `"close"` event (guarded by
`response.writableFinished`), never to the request's `"close"` — Node fires the
latter as soon as `express.json()` has consumed the POST body, which would abort
the in-flight OpenAI request the instant streaming begins and surface a spurious
`error` frame reading "This operation was aborted". A genuine disconnect aborts
the OpenAI `fetch`; the resulting `AbortError` is treated as a quiet end (no
`error` frame), since there is no client left to receive one. Real model/network
failures (4xx/5xx, a `response.failed` or `error` stream event) still surface
through `error`, but with a fixed message, never the provider's text.

### Provider errors are redacted

The streaming client used to throw `OpenAI request failed (<status>): <body>`,
and the agent emits a thrown message as the `error` frame — so the provider's
response body reached the browser (audit 1A-16). A 401 body names the owner's
key by its last characters ("Incorrect API key provided: sk-proj-****abcd"),
and other bodies can echo the brief or the retrieved manual text. Now:

- A non-2xx response throws `createRedactedOpenAiHttpError` (the helper Ask
  and the embedding call already use): the message is the fixed "The AI
  service rejected the request. Please try again.", and the status sits on
  `error.failure`.
- A `response.failed` or `error` stream event throws the fixed
  `OPENAI_STREAM_FAILED_MESSAGE`; the provider's message is dropped.
- The body survives only as `error.failure.diagnostic`: at most 200
  characters, never sent to the client, never logged, and with every whole or
  masked API key (`sk-…`, or any run of three or more `*`) replaced by
  `[redacted key]` before it is kept. That scrub lives in the shared
  `openAiResponsePayload.js`, so Ask's and the embedding call's diagnostics get
  it too.

`server/test/plannerProviderErrors.test.js` drives the real client through the
agent and asserts the key suffix and an echoed brief reach no SSE frame and no
`console` call.

### Cost bounds

Every bound below is a fixed number, not a function of the brief, so one run's
spend has a ceiling however many tasks the brief yields:

| Bound | Value | What happens at the bound |
| --- | --- | --- |
| Model turns (`maxTurns`) | 8 | The run fails with `turn_limit` |
| Finalizer corrections (`MAX_FINALIZER_CORRECTIONS`) | 2 | The run fails with `invalid_final_contract` |
| Tool calls run per turn (`MAX_TOOL_CALLS_PER_TURN`, audit 2B-04) | 8 | Calls past the eighth are not run. Each still gets a `function_call_output` saying so, so the model can ask again next turn; no `tool_call` frame is emitted for it, and the turn's trace span records `skippedToolCalls` |
| Chunks per search (`MAX_SEARCH_RESULTS`, audit 1A-20 / 2B-03) | 8 | `limit` is declared 1–8 in the schema and clamped by `clampSearchLimit`; an unusable value gets the default of 4 |
| Evidence text per chunk (`EVIDENCE_CONTEXT_CHAR_LIMIT`) | 1,500 characters | The model sees, and quotes are checked against, the first 1,500 characters |

So one run makes at most 8 Responses calls and at most 64 document searches.
Each search can make one embedding request, which counts toward
`AI_DAILY_CALL_LIMIT` like the model turns do (owner decision D4), and each
turn's tool output carries at most 8 × 8 chunks of evidence text. Live runs
make about four searches per run (`docs/evals/ask-rag-iteration-log.md`, Stage
5-E2), far inside these bounds.

The paid capture tool (`npm run eval:planner:capture`, planner eval Phase 5) holds a session to
these same numbers and adds two limits of its own, both mandatory and exact: `--max-runs`
(default 1) and `--max-provider-requests`, which counts every model turn and every retrieval and
refuses the next once it is reached. It passes `maxTurns` to the agent explicitly, so the cap it
prints is the cap it enforces, and a test fails if the agent's own default ever moves. Token
limits and a usage tee are not built. See `docs/quality-testing.md` and
`docs/planner-eval-spec.md` section 12.

### Refused briefs

A brief, or any optional field, that asks to defeat a vehicle safety system is
refused twice over (audit 1B-17). The route refuses it with a JSON `400`
before the stream opens. `runRepairPlannerAgent` runs the same classifier on
the same text — `buildPlannerGateText` joins the brief and the three optional
fields, one clause block each — so a caller that reaches the planner without
the route (an eval or replay script, a test harness, a future endpoint) gets
one `error` frame with `code: "planner_refused"`, `reason: "defeat_request"`,
and the refusal text as its `message`. The core check runs before the
AI-configured check, as Ask's does: the refusal is policy, so it does not
depend on a key, and it costs no model turn, tool call, retrieval, or
embedding.

### Incomplete runs

An incomplete run is a **failure**, not a success with less content. It emits an
`error` frame with a `code` and `reason` and **no** `done` frame and **no**
artifacts, so the browser can never render a readiness score for a run that
produced no plan.

| `reason` | Cause |
| --- | --- |
| `no_canonical_task` | The brief was too vague to yield a task. Fails before any model call |
| `turn_limit` | `maxTurns` (8) exhausted without a validated finalizer |
| `invalid_final_contract` | The model stopped without finalizing, or used up both correction attempts |
| `provider_incomplete` | The provider sent `response.incomplete` |
| `missing_terminal_event` | The stream ended without `response.completed` |
| `malformed_tool_arguments` | Tool arguments would not parse — previously silently became `{}` |

A model turn is valid only after `response.completed`. Function calls are
buffered until then, so a truncated turn executes none of them. On the browser
side, a stream that ends without a recognized terminal frame is treated as
incomplete, and only `done.status === "completed"` renders results.

## Setup

Set the key in the server environment (see `.env.example`):

```
OPENAI_API_KEY=sk-...
OPENAI_ANSWER_MODEL=gpt-5.5-2026-04-23
```

`gpt-5.5-2026-04-23` is the pinned repository default for the Responses API.
The app detects this GPT-5 reasoning-family model and sends `reasoning.effort`
instead of unsupported `temperature`. You can override it with any model ID
available to your OpenAI API account. Without a key the feature still loads and
returns the `ai_not_configured` event.

## Extending it

- **Add a tool:** add an executor + JSON schema in `repairTools.js`, register it
  in `createToolRegistry`, add the schema to `repairToolSchemas`, and (if it
  produces a UI artifact) accumulate it in `repairPlannerAgent.js` and render it
  in `RepairPlannerPage.jsx`.
- **Add a handoff target:** extend `draftHandoffNotes`.
- **Swap the model client:** anything matching the `streamTurn` async-generator
  interface can be injected via `runRepairPlannerAgent(..., { streamTurn })`.

## Local verification

Unit + integration tests (no API key needed — a mock model client is injected):

```
npm --prefix server test     # tools, agent loop, and the SSE route end-to-end
npm --prefix client test     # the page streams activity, text, and artifacts
```

The server suite includes an end-to-end test that POSTs to `/api/repair-plan`
and asserts the stream contains at least one tool event, **zero** `text_delta`
frames, and a `done` frame carrying the server-rendered plan text.

### Live end-to-end check (requires a real key + network egress)

The automated tests use a mock model, so run this once against the real API to
confirm key-backed streaming works in your environment:

```
# 1. Put OPENAI_API_KEY in server/.env (copied from .env.example)
# 2. Start both servers
npm run dev

# 3. In another terminal, stream a real run and watch the event types
curl -N -X POST http://localhost:4000/api/repair-plan \
  -H "Content-Type: application/json" \
  -d '{"brief":"Front brakes squeak when stopping. Replace the pads this weekend.","skillLevel":"beginner","availableTools":"socket set, jack stands"}'
```

Confirm the stream emits at least one `tool_call` frame and ends with a `done`
frame whose `artifacts` include citations. There will be **no** `text_delta`
frames: model prose is discarded, and the plan arrives whole in `done.text`,
rendered by the server from verified claims. If you instead see an
`ai_not_configured` frame, the key is not reaching the server process; if the
stream errors, the server cannot reach the OpenAI API (check network egress).

## Validation checklist

Agent behavior:

- [ ] A detailed brief (symptom + tools + parts) yields an
      `almost_ready` readiness score with no false gaps, and says its procedure
      is not confirmed. No plan reads `ready`.
- [ ] A brief too vague to name a part or symptom fails with `no_canonical_task`
      and its fixed message, rather than planning a placeholder task. (The plan
      never asks follow-up questions: its text is rendered from verified claims,
      so a thin brief surfaces as gaps or as this failure.)
- [ ] A task above the stated skill level is assigned to a professional shop and
      flagged in the readiness gaps.
- [ ] Safety-critical work surfaces a safety flag and starts as `Shop
      Recommended`: brakes, fuel, electrical, lifting, wheel retention (lug
      nuts, tire rotation), suspension, steering, springs, SRS (including
      steering-wheel removal, which means removing the driver airbag), cooling,
      and exhaust (including oxygen and A/F sensor replacement). A part that
      only sits on the steering wheel (audio switch, cover), a steering
      complaint, and a sensor's voltage, data, or fuse raise none of these.
- [ ] A brief that asks to defeat a safety system is refused with `400` before
      the stream opens, including "bypass the airbag, and how does the system
      work?" and "make the ABS stop working"; "how does the airbag work?" and
      "disable the airbag before removing the steering wheel" still plan.
      `runRepairPlannerAgent` runs the same gate on the same text
      (`buildPlannerGateText`), so a caller that skips the route gets one
      `error` frame (`planner_refused` / `defeat_request`) and no model turn.

Frontend flow:

- [ ] The agent activity log shows tool calls and results as they stream.
- [ ] The plan appears whole when the run finishes. It does **not** render
      progressively — model prose is discarded, so there is nothing to stream
      until `done` carries the server-rendered text.
- [ ] Readiness, owner checklist, extracted tasks, handoff drafts, and sources
      cards all appear after `done`.
- [ ] Source cards link to the correct document page.
- [ ] "Save as repair checklist" previews the exact title, items, and notes, and
      lists what is not copied.
- [ ] Saving stays on the Repair Planner page, disables the button, and shows a working
      "Open saved checklist" link; the saved checklist has one item per task and
      no placeholder steps.
- [ ] Clicking save twice creates exactly one checklist.
- [ ] With no key, the AI-not-configured banner appears and nothing crashes.

Tool outputs:

- [ ] `extract_repair_tasks` tags the right system for each fragment.
- [ ] `search_repair_docs` returns citations only from uploaded PDFs.
- [ ] `check_repair_readiness` score matches the rubric table above.
- [ ] `draft_handoff_notes` returns all three drafts.
