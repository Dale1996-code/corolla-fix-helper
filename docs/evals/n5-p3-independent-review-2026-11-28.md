# N5 P3 independent review (PR #210) and its remediation

**Review:** Codex, 2026-11-28, of PR #210 head `559946a` against `main` `52468f8`, Node 24.22.3.
Verdict: request changes. **Remediation:** 2026-11-29, on the same branch
(`claude/n5-applicability-verification`), test-first. Every example below is the reviewer's
synthetic text or new synthetic text; none is from a real manual.

Each finding was reproduced independently before any change: a script calling `verifyEvidence`
directly, then a new route-level test file (`server/test/askRouteApplicability.test.js`) that runs
the real `POST /api/ask` route, Ask core, verifier, citation builder, and response contract, with
only retrieval and the model reply injected. On `559946a` it failed 11 of 13 cases; the defect
cases failed on the answer itself (`answered` where the claim must be refused), the controls only
on the new `excludedEngine` field.

## Findings

### 1. A passing engine reference switched which engine owns the next figure (P1)

- **Reproduced:** yes. `2AZ-FE engine: Oil drain plug 37 N*m. Use the same tool as the 2ZR-FE.
  Oil drain plug 40 N*m`, claim "The oil drain plug torque is 40 N*m." quoting the last
  specification, owner 2ZR-FE → `answered`, bound citation, `applies` / `2ZR-FE`.
- **Root cause:** `findScopeMarkers` gave every known code that was not a title, block, legend,
  diagram, or link the kind `row_label` by default, so "the 2ZR-FE" in a comparison opened a
  2ZR-FE row.
- **Correction:** a code is a row label only in a label position — followed (past an optional
  "engine"/"models"/"type" word) by a colon, a figure, or a capitalized word; in parentheses; or
  right after "for", "w/", or an exclusion word. Otherwise it is a new kind, `mention`, which
  leaves the stretch after it `unresolved` until the next label, numbered step, or title, unless
  it repeats the engine already in force. A mention still pairs into a column header. Tagger
  version `scope-v1` → `scope-v2`, so a scope stored under the old rule is stale.
- **Agreement with the review:** as recommended ("restrict scope changes to recognized headings
  and row labels … treat the figure as unresolved"). The tagger stays profile-free, so a mention
  of the owner's own engine in unscoped text is also `unresolved` rather than `applies`.
- **Regression coverage:** route test (refused, gap "does not make clear which engine"; controls:
  a real `2ZR-FE engine:` row still `applies`, an unmarked figure still `not_stated`); 6 tagger
  tests (label shapes stay labels, prose is a mention, the reviewer's scope, a repeated engine,
  unscoped text, two codes in prose still a header); oracle row `N5-AP-review-passing-mention`;
  mutation checks (rule off: 5 failing; mention read as its engine's row: 4; repeat check off: 1).
- **Measured:** 22 codes in the 20,447-chunk library are mentions (mostly OCR'd legend keys such
  as "+8: 2ZR-FE", one bulletin sentence, and codes cut at a chunk edge); the engine scope at all
  364,836 printed numbers is unchanged.
- **Status:** resolved. **Limit:** a passing reference written in a label shape ("… same as the
  2ZR-FE Oil drain plug 40", with no full stop) is still read as a label.

### 2. An engine named in the claim after "1.8L" bypassed the check (P1)

- **Reproduced:** yes. Claim "For the 1.8L (2AZ-FE), the oil drain plug torque is 40 N*m." against
  `Oil drain plug 40 N*m` → `answered`, `not_stated`.
- **Root cause:** `claimEngines` read the claim with the manual-side rule that skips a code after
  "1.8L (" as the vehicle designation, so the claim's explicit 2AZ-FE was never compared.
- **Correction:** `findScopeMarkers` gains a `keepDesignations` option (off by default, so the
  manual side is unchanged); `claimEngines` uses it and skips only the car's own
  "1.8L (2ZR-FE)". The account header stays blanked on both sides.
- **Agreement:** as recommended.
- **Coverage:** route tests (refused against an unmarked row, "does not say which engine";
  refused against a 2ZR-FE row, "another engine"; control: "1.8L (2ZR-FE)" still names the car);
  unit test; oracle rows `N5-AP-review-claim-designation-other` / `-own`; mutation (4 failing).
- **Status:** resolved. **Limit:** a claim naming an engine by size ("for the 2.4L") is not read as
  naming an engine — sizes collide with capacities ("4.2 L") — and is shown with the per-claim
  line of finding 5.

### 3. The response named the excluded engine as the match (P2)

- **Reproduced:** yes. `<Except 2AZ-FE> Oil drain plug 40 N*m`, owner 2ZR-FE →
  `{"verdict":"applies","engine":"2AZ-FE"}`, and the response contract accepted it.
- **Root cause:** `judgePlacement` copied the scope's code into `engine` whether the scope named it
  or excluded it; `checkApplicability` only required a non-empty string.
- **Correction:** `engine` is the owner's engine for every `applies`; a new field `excludedEngine`
  carries the excluded code (else `null`). The response contract now requires all three fields,
  engine-code shapes, both `null` unless `applies`, and `excludedEngine` never equal to `engine`.
- **Agreement:** as recommended ("preserve the distinction … add a route-level assertion").
- **Coverage:** route test asserting `{ verdict: "applies", engine: "2ZR-FE", excludedEngine:
  "2AZ-FE" }` with the contract validated on the real response; control "Except 2ZR-FE" still
  refused; 5 new contract cases; unit test; mutations (engine from the scope: 2 failing; field
  dropped: 2; contract equality check off: 1).
- **Status:** resolved. The field is new in the API; `docs/api.md` documents it.

### 4. Quoting the wrong-engine heading with an instruction let it pass (P2)

- **Reproduced:** yes. `<2AZ-FE> Tighten the cover securely.`: quoting only the instruction was
  refused (`wrong_variant`); quoting it with the heading was accepted as `unresolved`.
- **Root cause:** a statement was judged over every segment its quote covered. The "<" before the
  code sits in the preceding, unscoped segment, so the quote looked mixed, and a mixed statement
  was accepted as `unresolved`.
- **Correction:** a covered stretch holding only a label's own words and punctuation ("<",
  "(for ", "Except ") is skipped, so the quote is judged by the text under the heading. A quote
  whose text really spans another engine's scope and any other scope is refused
  (`variant_unresolved`, `mixed_quote`); one spanning the owner's and unmarked text is still kept
  as `unresolved`.
- **Agreement:** as recommended ("judge the instruction's text after its heading, and carry
  through the explicit wrong-engine rejection"), and extended to the mixed case the review
  implied.
- **Coverage:** route tests (both quotes refused; a quote spanning both engines' steps refused;
  control: the owner's heading quoted with its step `applies`); 2 unit tests; oracle rows
  `N5-AP-review-heading-in-quote`, `-step-mixed-engines`, `-own-heading-in-quote`; mutations
  (label words counted as content: 3 failing; mixed refusal off: 3).
- **Measured:** 306 of 36,687 instruction quotes newly refused with 2ZR-FE saved (55 with none):
  235 print only the other engine's text, 50 both engines' (the probe's sentence crossed a block
  boundary), 21 start inside a stretch the stored scope or an earlier block gives to 2AZ-FE. 138
  move from `unresolved` to `applies`.
- **Status:** resolved. **Limit:** two "(for X)" blocks under 40 characters apart with no figure
  between them are read as a column header (an older rule), so a short step inside one is
  `unresolved` and kept, with the per-claim line; a figure there is refused.

### 5. Known scope loss reached the browser with no claim-level warning (P2)

- **Reproduced:** yes, for an unparenthesized heading followed by a numbered step, a trailing
  engine label, and a "(2.4L)" label — each `not_stated` and accepted. The page-break and
  repeated-heading cases follow from design §7 prerequisites (1) and (3) and were not re-run on
  real pages. `SearchPage.jsx` spread `applicability` into each claim but rendered nothing from it.
- **Root cause:** the per-claim UI line was planned for P4, so P3 shipped the verdict in the API
  only; the page's general note ("Not checked: … whether the page applies to this car") was the
  only signal.
- **Correction:** each verified claim now shows one "Engine:" line beside it, from a strictly
  validated `applicability`: "the cited text gives this for the 2ZR-FE", "… for every engine
  except the 2AZ-FE", "… does not say which engine this is for. Check that the page covers your
  engine." (`not_stated`, amber), "… does not make clear which engine …" (`unresolved`, amber), and
  "not checked for this claim" for a missing or inconsistent field — never a match. Explicitly
  incompatible evidence stays rejected (findings 1–4); the line is for the cases where nothing in
  the text pairs the figure with an engine.
- **Agreement, in part:** the review offered "flag … or withhold … where there is conflicting
  scope". Flagging was chosen for `not_stated`, because withholding every unmarked figure would
  remove most of the library from Ask (32,221 of 33,567 accepted self-quotes are `not_stated`).
  Where the scope conflicts, the figure is already refused (`unresolved`). The general note is
  kept.
- **Coverage:** 2 client tests (four verdict lines; five malformed or inconsistent values all read
  "not checked" and never "gives this for"); mutations (exclusion check off: 1 failing; missing
  field shown as a match: 1; line not rendered: 2).
- **Status:** resolved as a safeguard. **Limits, documented:** a block continued over a page
  break, an unparenthesized heading past its next numbered step, an engine label printed after its
  figure, and size labels are still read as `not_stated`, now with the line.

### 6. The documented regression-test split was wrong (P3)

- **Reproduced:** yes. The 27 `N5-AP-*` rows are 17 must-reject and 10 controls; the PR text, the
  iteration log, and the TODO-test audit said 20 and 7.
- **Correction:** the log and the audit are corrected in place, marked as corrections. The PR
  description still says 20/7: it was not edited (no GitHub change without the owner's approval).
  With the 7 review rows there are now 34: **21 must-reject, 13 controls**. On `559946a` the 4 new
  must-reject rows fail and every control passes; on `52468f8` all 21 must-reject rows fail and
  every control passes.
- **Status:** resolved in the repository; the PR body needs the owner's edit or approval.

### Also raised: stored metadata trusted on its version alone

- **Reproduced, and worse than stated:** a current-version stored scope with an engine value the
  tagger never writes was accepted by `readEntryScope`. `{"value":"BANANA","exclude":false}` then
  failed closed (read as another engine), but `{"value":"BANANA","exclude":true}` read as
  "every engine except BANANA" and made an unmarked figure `applies`.
- **Correction:** a stored value must be a known code on its own axis (engine codes on the engine
  axis, plants on the plant axis), under a kind that carries a value (title, block, row label);
  an unresolved scope must carry a kind the tagger stores; neither may have extra fields. Anything
  else is `unreadable` and the chunk is read on its own.
- **Coverage:** route test (the "except BANANA" scope yields `not_stated`, never `applies`;
  control: a valid 2AZ-FE scope still refuses); unit test with 9 malformed and 4 valid scopes;
  mutations (value check off: 2 failing; kind check off: 2; extra fields allowed: 1).

### Also raised: verification claims

- The P3 report said the local run matched CI. `npm run verify` runs CI's steps **except**
  `npm run backup:drill`; this remediation runs both and reports them separately.
- `DATA_MODEL.md` still said nothing reads the scope columns; corrected (only the Ask verifier).
- The paid `eval:answers` run before merge is still owed (see below).

## What was not changed, and why

- No retrieval filtering, planner enforcement, or other vehicle axis (out of scope; N5 P4–P6).
- No size-label ("2.4L") reading, page-break continuation, or trailing-label reading: each needs
  its own measurement, and each is now surfaced per claim instead.
- No change to legitimate shared figures: a value both engines print still verifies from the
  owner's block, and an unmarked figure is still accepted as `not_stated`.

## Outstanding before merge

- **A paid `eval:answers` run** (owner approval). Every check above uses the manual's own
  sentences or synthetic claims; how the current model words its claims against these rules is
  unmeasured. The free replays use synthetic captures with no engine markers.
- The owner's PR-body correction (finding 6), and the deployment steps the review listed: stop the
  app, take a backup, save the engine code in Settings → Variant details, run
  `npm run backfill:applicability -- --dry-run`, then `--apply` (it re-tags at `scope-v2`).
