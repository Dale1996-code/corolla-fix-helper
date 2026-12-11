# Troubleshooting

Use this when local setup, tests, or a demo run fails. For step-by-step operational procedures (start/stop, health checks, recovery), see the [runbook](runbook.md).

## Node Version Is Wrong

Check:

```powershell
node -v
```

Expected: `v24.x`.

This app uses Node's built-in SQLite support. Node 20 is not the expected runtime for this repo.

## Packages Are Missing

Symptom examples:

- `vite is not recognized`
- `Cannot find package`
- `ERR_MODULE_NOT_FOUND`

Fix:

```powershell
cd C:\Users\daleb\source\corolla-fix-helper
npm run install:all
```

## Port Already In Use

Default ports:

- backend: `4000`
- frontend: `5173`

If a port is busy, stop the other process or change the port in `server\.env`.

## Backend Starts But Frontend Cannot Call API

The app uses no CORS: the frontend calls relative `/api` URLs, and in dev the Vite proxy in `client/vite.config.js` forwards them from port 5173 to the backend on 4000. Check:

1. The backend is running: `http://localhost:4000/api/health` returns OK.
2. If you changed `PORT`, the Vite proxy target in `client/vite.config.js` matches it.
3. Open the app at `http://localhost:5173` (dev) or `http://localhost:4000` (after `npm start`), not as a file or from another port. A page on any other address is refused (status 403), which is how other websites are kept from using the app.
4. A "This server does not answer to …" error (status 421) means the browser used a name the app doesn't know is this computer. Use `localhost`, or see `ALLOWED_HOSTS` in `docs/environment-variables.md`.

A `CORS_ORIGIN` line left in an old `server\.env` does nothing and can be deleted.

## Data Disappeared

Check which database and uploads folder the app is using:

1. Open Settings.
2. Look at runtime info.
3. Confirm `DATABASE_FILE` and `UPLOADS_DIR` point where you expect.

For a VM or Docker run, those paths should point to persistent storage.

## PDF Upload Or Extraction Fails

Check:

- the file is a PDF
- the file is below `MAX_UPLOAD_SIZE_MB`
- the uploads folder exists and is writable
- the PDF has extractable text

Some PDFs are scans or images. The app can OCR low-text pages if Tesseract and Poppler are installed on the machine running the backend.

Check OCR tools:

```powershell
tesseract --version
pdftoppm -v
```

If either command is missing, install the OCR tools or set `OCR_ENABLED=false` in `server\.env`. Text PDFs will still import without OCR. Scanned PDFs will show an extraction status starting with `ocr_unavailable:` until OCR is available.

## Backup Export Fails

The app builds backup archives itself; no system `tar` is needed. If an export fails, the backend terminal logs `Backup export failed: …` with the reason. `npm run backup -- "<folder>"` makes the same archive from the command line and explains each failure; see `docs/backup-restore.md`.

## Docker Container Starts But Data Does Not Persist

Make sure Docker is run with a volume mount:

```bash
-v /opt/corolla-fix-helper-data:/data
```

And matching env values:

```bash
-e DATABASE_FILE=/data/corolla-fix-helper.db
-e UPLOADS_DIR=/data/uploads
```

Without the volume, data can disappear when the container is replaced.

## Ask Your Documents Says AI Is Not Configured

Ask AI needs `OPENAI_API_KEY` in the server environment before it can generate OpenAI answers. (The Search sections on the same page do not — they never call a model.)

If you see an AI-not-configured message:

1. Stop the backend.
2. Add `OPENAI_API_KEY=placeholder-openai-key` to `server/.env`, replacing the placeholder with your real key only in that local file.
3. Keep `OPENAI_ANSWER_MODEL=gpt-5.5-2026-04-23` unless you intentionally want another model available to your OpenAI API account.
4. Keep `OPENAI_EMBEDDING_MODEL=text-embedding-3-small` and `OPENAI_EMBEDDING_DIMENSIONS=512` unless you intentionally rebuild all embeddings with another pair.
5. Start the backend again.

Do not commit a real OpenAI key. The app can still run without the key, but Ask cannot generate answers.

## Ask Finds No Answer After Importing PDFs

If the PDFs have extractable text or OCR text but Ask still cannot find matching passages, rebuild embeddings:

```powershell
npm run embed:backfill
```

This only embeds chunks that are missing the current embedding version. It does not re-upload PDFs or delete your documents.
