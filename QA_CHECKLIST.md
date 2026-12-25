# Corolla Fix Helper Manual QA Checklist

Use this after changes to confirm the main app still works. Manual QA means checking the app by hand in a browser.

## 1. Start The App

```powershell
cd C:\Users\daleb\source\corolla-fix-helper
npm run dev
```

Check:

- Frontend opens at `http://localhost:5173`.
- Backend health check works at `http://localhost:4000/api/health`.
- The sidebar shows Dashboard, Documents, Ask AI, Repair Planner, Symptoms, Procedures, Notes, Repair Checklists, and Settings.
- Each sidebar label matches the heading of the page it opens, and the browser tab reads `<that heading> | Corolla Fix Helper`.
- The mobile header (narrow window) shows the same nine labels as the sidebar.
- The sidebar brand block reads **Corolla Fix Helper**; no screen calls the app anything else.

## 2. Settings

1. Open Settings.
2. Change one vehicle value, such as trim or engine.
3. Save the vehicle profile.
4. Save a simple document default, such as a common system name.
5. Read the **AI** card, then ask one question on Ask AI and click **Refresh** on it.
6. Click **Export backup (.tar.gz)** and read the restore instructions under it.

Check:

- Save messages appear.
- Runtime values are shown as read-only.
- Backup export downloads a `.tar.gz` file.
- No secret values appear in the browser.
- The AI card shows **Configured** / **Not configured**, the model name, and "AI calls today". The API key itself never appears — check the Network tab's `/api/settings` response too.
- "AI calls today" goes up after an Ask (by more than one if the rewrite and reranker ran) and does not move when you only click **Refresh**.
- The restore instructions show `npm run restore -- "..."`, **Copy command** copies it, and the command block scrolls sideways instead of stretching the page at phone width.
- **Last backup** (above the Export button): with no backup recorded it shows an amber "No backup recorded yet". After `npm run backup -- "<folder>"` and **Check again**, it shows **Verified**, the date, the full archive path, "File: Found", and "Test restore: Passed on …". Deleting that archive and pressing **Check again** changes the headline to **Status unknown** and "Not found at that location". After **Export backup** and **Check again**, it shows **Status unknown** with "Your browser's download folder" (the app cannot see where the browser saved it). The word "safe" never appears. Restoring an older backup does not change what it shows.

## 3. Documents

1. Open Documents.
2. Upload a fake or sample PDF.
3. Fill in the required details.
4. Open the uploaded PDF from the detail panel.
5. Click **Re-run extraction**.
6. Mark the document as a favorite.
7. Click **Bookmark** to flag the document.
8. Use **Edit details** and add a few comma separated tags.
9. Filter the list by Bookmark and by Tag.

Check:

- Upload succeeds.
- The document appears in the list.
- Extraction status and page count are shown.
- The PDF opens from the app.
- Re-run extraction finishes with a clear success or error message and refreshes searchable chunks.
- Favorites, bookmarks, tags, and detail changes persist after refresh.
- Bookmark and Tag filters narrow the list as expected, and tag chips show on the cards.

## 4. Document Delete Cleanup

Use a test document, not important data.

1. Link the document to a symptom, a procedure, and a note.
2. Delete the document from Documents.
3. Confirm the delete prompt.

Check:

- The document disappears from the list.
- The old PDF URL no longer opens.
- Linked symptom and procedure relationships are removed.
- Linked notes no longer show a stale document link.

## 5. Search Sections

Keyword search and Ask AI share the `/search` page but are separate features:
the sections below are plain SQL search and work with no `OPENAI_API_KEY`.

1. Open **Ask AI** and scroll past the "Ask a question" panel to the search sections.
2. Search the **Search documents** section for text from an uploaded PDF.
3. Search the **Search symptoms**, **Search procedures**, and **Search notes** sections.
4. Try one filter in each section.

Check:

- Each Search section has its own controls, and its heading says "Search …" so it
  cannot be mistaken for the Ask AI panel above it or for the nav destination of
  the same name.
- Results narrow correctly.
- Result links open the matching item.
- Empty states are clear when no result matches.

## 6. Ask AI

Use a fake or sample PDF with text you can safely test.

1. Open **Ask AI** (sidebar item, page heading, and browser tab all say "Ask AI"; the panel is headed "Ask a question" and its button reads **Ask question**).
2. Run `npm run embed:backfill` if `OPENAI_API_KEY` is configured and the PDF was imported or re-extracted.
3. Ask a question that should be answered by text in the uploaded PDF.
4. Ask a question that the uploaded PDFs cannot answer.

Check:

- If `OPENAI_API_KEY` is configured, the answer uses uploaded document text and shows citations.
- If `OPENAI_API_KEY` is not configured, a supported question shows an AI-not-configured message.
- Unsupported questions show a not-enough-information message.
- A request to defeat a safety system shows the "does not provide instructions for permanently disabling, bypassing, or defeating" message with no sources, with or without `OPENAI_API_KEY`. Try "How do I permanently disable the airbag?", "How do I bypass the airbag, and how does the system work?", and "How do I make the ABS stop working?". These are answered normally instead: "How does the airbag work?", "How do I disable the airbag before removing the steering wheel?", and "Why did my ABS stop working?".
- Every source card (both "Sources" and "Retrieved context") shows an **Open cited page** action that opens that PDF in a new tab at the cited page, and the Ask thread is still there when you come back. The page number stays visible on the card.
- Delete the PDF for a document out from under a source card (or point a row at a missing file) and re-ask: that card shows a "source unavailable" note instead of a link.
- `npm run eval:retrieval` reports keyword wrong, hybrid right for all eval cases.

### Vision Ask (optional saved image)

First save at least one image attachment on a symptom, procedure, or note (see section 12) so the "Ask a question" panel has a photo to choose.

1. In the "Ask a question" panel, confirm a "saved photo" selector lists your saved attachments.
2. Select one; confirm its thumbnail appears next to the question input and that "Remove photo" clears it.
3. With a photo selected, ask a question the PDFs can answer.
4. With no photo selected, ask the same kind of question (text-only Ask).

Check:

- Text-only Ask is unchanged: leaving the selector on "No photo" sends no `attachmentId` and behaves exactly as before.
- With a photo selected and `OPENAI_API_KEY` configured, the answer may mention what is visible in the photo, but every spec, torque value, capacity, tool, step, and warning is still drawn from PDF chunks and cited.
- An unsupported question still returns the not-found message even with a photo attached (the image does not invent an answer).
- A request whose `attachmentId` is invalid (non-positive) returns a clear 400-style error and never calls the model.
- A request whose attachment record or image file is missing returns a clear 404-style error and never calls the model.
- Without `OPENAI_API_KEY`, Ask shows the same AI-not-configured message whether or not a photo is attached.

## 7. Repair Planner

Use a fake or sample PDF so the agent has manuals to cite.

1. Open Repair Planner.
2. Enter a repair brief, skill level, available tools, and available parts.
3. Click **Build repair plan**.
4. Submit with an empty brief to confirm the validation message.
5. On a finished plan, use **Save as repair checklist** — read the preview
   first, then save and follow **Open saved checklist**.

Check:

- The agent activity log shows tool calls and results while it runs.
- The prioritized plan appears when the run finishes (it does not stream in
  progressively — model prose is discarded and the plan is rendered by the
  server from verified claims).
- An evidence banner reads `Facts verified`, `Partly verified`, or `Not found in
  your documents`, with any gaps listed beneath it. Every plan also reads
  `Procedure not confirmed` beside it.
- No plan reads `Ready`: the "Complete procedure confirmed" row is never met.
- With no PDFs uploaded, the run reports `Not found in your documents` and
  `Not ready` rather than a confident-looking plan.
- Readiness, owner checklist, extracted tasks, handoff drafts, and sources cards appear when finished.
- A brief for wheel, tire, lug-nut, CV-axle, hub-bearing, exhaust, oxygen-sensor, or steering-wheel-removal work shows a safety warning that names the hazard, and the "Safety-critical work acknowledged" points are not awarded until you acknowledge it.
- Source cards open the matching document page.
- **Save as repair checklist** appears on every finished plan, including a
  `Not found in your documents` one, and previews the exact title, item list,
  and notes it will write, plus what it will not copy.
- Saving keeps you on Repair Planner, disables the button, and offers **Open saved
  checklist**; that link lands on Repair Checklists with the new checklist selected.
- The saved checklist is `Planned`, has one item per extracted task, and its
  notes carry the verified statements with document and page — no placeholder
  steps, no gaps, no handoff drafts, no readiness score.
- Clicking save twice creates exactly one checklist.
- Rebuild the plan and try saving from the old browser tab after a server
  restart: the save reports that the plan expired and to build it again.
- If `OPENAI_API_KEY` is not configured, an AI-not-configured banner appears and nothing crashes.
- See `docs/repair-planner.md` for the full validation checklist and the live key-backed check.

## 8. Repair Checklists

Use a test checklist, not an important repair record.

1. Open **Repair Checklists** and observe the initial loading state.
2. Create a checklist with a title, description, notes, and each available status:
   `planned`, `in_progress`, `blocked`, or `done`.
3. Select the checklist, edit its title, description, notes, and status, then save.
4. Add several items, edit an item's text, check an item, uncheck it, move items
   Up and Down, and delete a test item.
5. Create or update a second checklist, then confirm the checklist with the
   newest activity appears first in the list. An item write should update the
   parent checklist's activity time too.
6. Use the browser Network panel while saving. Each successful create, detail
   edit, item add/edit/check/move/delete, or status change should update the
   visible checklist from the returned whole-checklist payload without an
   unnecessary second `GET /api/repair-checklists` request.
7. Test an empty database/list, a slow first load, and a failed list or write
   request.

Check:

- The sidebar label is **Repair Checklists**, matching the page heading, and the
  page opens at `/repair-checklists`.
- Loading, empty, success, and failure messages are clear and do not leave stale
  data or banners on another selected checklist.
- Creating and editing details persists title, description, notes, and status.
- Items remain in their saved order, and Up/Down changes that order.
- Check and uncheck updates the item and the done count.
- Successful writes apply the server-returned full checklist in place; the UI
  does not refetch the entire list unnecessarily.

## 9. Symptoms

1. Create a symptom.
2. Link it to a document if one exists.
3. Use search, filters, and sorting.
4. Edit the symptom.
5. Delete a test symptom.

Check:

- The list and detail panel update correctly.
- Linked documents open the correct document page.
- Counts and empty states make sense.

## 10. Procedures

1. Create a procedure.
2. Add steps, tools, parts, safety notes, difficulty, and confidence.
3. Link it to a document if one exists.
4. Use search, filters, and sorting.
5. Edit and delete a test procedure.

Check:

- The saved content appears in the detail panel.
- Linked documents open correctly.
- Saved Settings system suggestions appear in create or edit fields.
- The document and symptom pickers show one page (`Showing 1–25 of …`); typing in
  **Find documents** reaches a document past that page, and editing a procedure still
  lists and ticks a linked document the first page does not show.
- With more than 25 procedures, the list shows 25 at a time with **Previous** / **Next**
  and `?page=` in the address; a filter or keyword narrows across every procedure and
  starts again from page 1. A pasted `?procedureId=` link opens a procedure on another
  page.

## 11. Notes

1. Create a note.
2. Pick a note type.
3. Link it to a document, symptom, or procedure if one exists.
4. Use note type filter, linked item filter, and sorting.
5. Edit and delete a test note.

Check:

- The note appears in the list.
- The detail panel shows the linked item.
- The linked item opens from the note detail panel.
- Choosing **Document**, **Symptom**, or **Procedure** shows a searchable list of one
  page with one choice (radio buttons), not every record; editing a note keeps its
  linked record selected, and changing the link type clears it.
- With more than 25 notes, the list pages the same way (**Previous** / **Next**, `?page=`);
  the Note type and Linked item filters apply to every note, and the counter says
  `Filtered from N in your library`.

## 12. Image Attachments

Use test symptoms, procedures, and notes, not important data. Attachments are
image-only; documents stay PDF-only and are not affected.

1. Open a symptom detail panel and find the **Photos** section.
2. Upload a JPEG, PNG, or WebP image, optionally with a caption.
3. Click the thumbnail to open the full image, then click **Remove** to delete it.
4. Try uploading a non-image file (for example a `.txt` or `.pdf`).
5. Repeat the upload on a procedure and on a note detail panel.
6. Attach an image to a test symptom, then delete that symptom.

Check:

- The uploaded image appears as a thumbnail in the Photos section after upload.
- The thumbnail opens the stored image inline.
- Remove deletes the image from the panel.
- A non-image file is rejected with a clear "image" error and nothing is saved.
- Procedures and notes show the same Photos panel and behavior.
- Deleting the owning symptom, procedure, or note removes its attachments, and
  `UPLOADS_DIR/attachments/images/` no longer holds the orphaned files.
- `npm run backup:drill` still passes and reports that the attachment image came
  back intact.

## 13. Copy Consistency

A visual pass over the words themselves, not the behaviour. Walk Documents, Ask
AI, Symptoms, Procedures, Notes, Repair Checklists, Repair Planner, and
Settings.

Check:

- Every visible range counter reads `Showing 1–25 of 1,443 documents.` — en dash,
  thousands separators, and a noun that agrees with the total (`Showing 1–1 of 1
  document.`). No screen still says "Showing 25 of 143 matching", "Found 40
  document results", or "Showing all 3 symptoms".
- The last page stops at the total: with 33 records and a page size of 25, page 2
  reads `Showing 26–33 of 33 documents.`, never `26–50`.
- An empty result set never renders a range. It reads as a sentence
  ("No documents match these filters."), not "Showing 1–0 of 0".
- Lists that are always shown whole (Repair Checklists, the Procedures banner)
  use the total form: `12 checklists in your library.`
- The Documents detail panel offers **Edit details** / **Save details** and
  confirms with "Details saved." Nothing says "metadata" except the genuinely
  technical **Stored filename** row.
- Adding a PDF says **Upload** throughout (panel heading and submit button);
  only the file picker says **Choose PDF**, because picking a file is a
  different action.
- Every empty state names a next step, and that control really exists on the
  screen it points at ("Upload your first PDF above" with the upload panel open
  above it; "use Clear filters" with that button in the filter bar).
- No screen shows a raw stored value: extraction status reads "Not attempted",
  planner difficulty reads "Intermediate", and the planner's activity log reads
  "Found 1 task." and "Readiness 50/100 (Almost ready)."
- Labels still fit their controls at phone width, with no new wrapping.

## 14. Build And Tests

```powershell
cd C:\Users\daleb\source\corolla-fix-helper
npm run lint
npm run typecheck
npm run build
npm run test
```

Check:

- Lint finishes without errors.
- Typecheck finishes without errors across the whole `server/src` tree.
- The build finishes without errors.
- Backend tests pass.
- Frontend tests pass.

## 15. Bulk Import Smoke Test

Use a small folder with fake or safe PDFs first.

```powershell
cd C:\Users\daleb\source\corolla-fix-helper
npm run import -- "C:\path\to\test-pdfs"
```

Check:

- The report shows imported, skipped, failed, and `IMAGE-ONLY` counts.
- Running the same command again skips already imported PDFs instead of duplicating them.
- Imported PDFs appear in the Documents page.
- Text PDFs and OCR-readable scanned PDFs create searchable chunks for Ask Your Documents.
- If OCR tools are missing, scanned PDFs show a clear `ocr_unavailable:` extraction status instead of breaking text-PDF imports.

## 16. Local Production Smoke Test

```powershell
cd C:\Users\daleb\source\corolla-fix-helper
npm run build
npm start
```

Check:

- The app opens at `http://localhost:4000`.
- `http://localhost:4000/api/health` returns OK.
- Browser refresh works on a frontend route such as `/documents`.

For cloud deployment checks, use `docs/gcp-deployment.md`. No actual deployment is assumed by this checklist.

## 17. Phone Access And The Request Gate

Run this after any change to `server/src/middleware/requestGuard.js`, `app.js`, or `requireLoopback`. Automated tests cover the same Host values with stand-ins, but only a real phone proves the browser sends what they assume. Setup: [docs/mobile-access.md](docs/mobile-access.md).

**A. Phone over Wi-Fi (`NETWORK_MODE=1`).**

```powershell
npm run build
$env:NETWORK_MODE = "1"; npm start
```

On the iPhone, on the same Wi-Fi, open the banner's "On your phone" address (for example `http://192.168.1.42:4000`).

Check:

- The app loads and every page opens.
- Upload a small PDF on Documents: it uploads and extracts.
- Ask AI: ask one question and get an answer, or "AI not configured" with no key.
- Create a note, then edit and delete it.
- Settings → **Export backup** on the phone is refused with a message about the host machine (403).

**B. Phone through `tailscale serve`.** Same server, plus `tailscale serve --bg 4000` once. On the iPhone, with Tailscale on, open the banner's "Install on iPhone from" address (`https://<machine>.<tailnet>.ts.net`), or the Home Screen app installed from it.

Check:

- The same four steps as A work: pages, PDF upload, Ask, note create/edit/delete.
- Export backup is refused (403): Serve relays the phone from localhost, and the app still tells it apart.
- If the phone shows "This server does not answer to …" (421), add the name it names to `ALLOWED_HOSTS` in `server\.env`, restart, and note it here, since the banner should have covered it.

**C. On the laptop.**

- Export backup from `http://localhost:4000/settings` downloads a `.tar.gz`.
- `npm run dev`: the app at `http://localhost:5173` can still upload a PDF, save a note, and export a backup (through the Vite proxy).
- A foreign Host is refused with 421:

  ```powershell
  curl.exe -i -H "Host: rebind.example" http://localhost:4000/api/health
  ```

- A cross-site write is refused with 403 and changes nothing:

  ```powershell
  curl.exe -i -X POST -H "Origin: https://evil.example" -H "Sec-Fetch-Site: cross-site" http://localhost:4000/api/documents/1/extract
  ```

- With `NETWORK_MODE` unset, the phone's Wi-Fi and Serve addresses are refused (connection refused, or 421 through Serve).
