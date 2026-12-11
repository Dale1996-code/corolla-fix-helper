import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import test, { after } from "node:test";
import express from "express";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "settings-export-test-"));
process.env.DATABASE_FILE = path.join(tempRoot, "test.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
fs.mkdirSync(process.env.UPLOADS_DIR, { recursive: true });

const { createBackupExportHandler, requireLoopback } = await import(
  "../src/routes/settings.js"
);
const { db } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { prepareBackup, verifyBackupArchive } = await import("../src/services/backupService.js");
const { writeTarGz } = await import("../src/services/backupArchive.js");

initializeDatabase();

after(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

class FakeResponse extends Writable {
  constructor() {
    super({ autoDestroy: false });
    this.headers = {};
    this.headersSent = false;
    this.statusCode = 200;
    this.jsonBody = null;
    this.chunks = [];
    this.destroyError = null;
  }

  _write(chunk, _encoding, callback) {
    this.headersSent = true;
    this.chunks.push(Buffer.from(chunk));
    callback();
  }

  _destroy(error, callback) {
    this.destroyError = error;
    callback();
  }

  setHeader(name, value) {
    this.headers[name] = value;
  }

  status(statusCode) {
    this.statusCode = statusCode;
    return this;
  }

  json(body) {
    this.jsonBody = body;
    this.headersSent = true;
    this.end();
    return this;
  }
}

// Stands in for writeTarGz with the same contract: it writes into `output`,
// resolves once `output` has finished, and rejects (with `output` destroyed)
// on failure, including when the handler destroys `output` to cancel.
function fakeWriter() {
  const control = { calls: 0, output: null };

  control.writeArchive = ({ output }) => {
    control.calls += 1;
    control.output = output;

    return new Promise((resolve, reject) => {
      control.write = (text) => output.write(text);
      control.succeed = () => output.end(() => resolve({ files: [] }));
      control.fail = (error) => {
        output.destroy(error);
        reject(error);
      };
      output.once("close", () => {
        if (!output.writableFinished) {
          reject(new Error("Premature close"));
        }
      });
    });
  };

  return control;
}

function buildHandler(writer, overrides = {}) {
  const cleanups = [];
  const handler = createBackupExportHandler({
    prepare: async () => ({ entries: [], trailer: null, cleanup: () => cleanups.push("cleaned") }),
    writeArchive: writer.writeArchive,
    logger: { error() {} },
    ...overrides,
  });
  return { handler, cleanups };
}


test("requireLoopback lets a request from the host machine through", () => {
  let nextCalled = false;
  const response = new FakeResponse();

  requireLoopback(
    { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost:4000" } },
    response,
    () => {
      nextCalled = true;
    }
  );

  assert.equal(nextCalled, true);
  assert.equal(response.jsonBody, null);
});

test("requireLoopback blocks a request from another device with 403", () => {
  let nextCalled = false;
  const response = new FakeResponse();

  requireLoopback(
    { socket: { remoteAddress: "192.168.1.42" } },
    response,
    () => {
      nextCalled = true;
    }
  );

  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 403);
  assert.match(response.jsonBody.error, /host machine/i);
});


test("Settings backup export returns 500 when preparing the backup fails, and writes nothing", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const logMessages = [];
  const { handler } = buildHandler(writer, {
    prepare: async () => {
      throw new Error('The backup entry "uploads/CON.pdf" uses a device name that Windows keeps reserved.');
    },
    logger: { error: (message) => logMessages.push(message) },
  });

  await handler({}, response);
  await once(response, "finish");

  assert.equal(response.statusCode, 500);
  assert.match(response.jsonBody.error, /Could not create backup export archive/);
  assert.equal(response.chunks.length, 0);
  assert.equal(writer.calls, 0);
  assert.match(logMessages.join("\n"), /CON\.pdf/);
});

test("Settings backup export returns 500 when the archive fails before any byte is sent", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const { handler, cleanups } = buildHandler(writer);

  await handler({}, response);
  writer.fail(new Error("Could not read uploads/gone.pdf for the backup: ENOENT"));
  await once(response, "finish");

  assert.equal(response.statusCode, 500);
  assert.match(response.jsonBody.error, /Could not create backup export archive/);
  assert.equal(response.chunks.length, 0);
  await nextTurn();
  assert.deepEqual(cleanups, ["cleaned"]);
});

test("Settings backup export destroys and logs a failed response after streaming starts", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const logMessages = [];
  const { handler } = buildHandler(writer, {
    logger: { error: (message) => logMessages.push(message) },
  });

  await handler({}, response);
  writer.write("partial archive");
  await nextTurn();
  writer.fail(new Error("uploads/brake.pdf got shorter while it was being backed up."));
  await once(response, "close");

  assert.equal(response.headersSent, true);
  assert.equal(Buffer.concat(response.chunks).toString(), "partial archive");
  assert.equal(response.destroyed, true);
  assert.match(response.destroyError.message, /got shorter/);
  assert.match(logMessages.join("\n"), /brake\.pdf got shorter/);
});

test("Settings backup export stops the archive and removes the snapshot when the download is cancelled", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const { handler, cleanups } = buildHandler(writer);

  await handler({}, response);
  writer.write("partial archive");
  await nextTurn();

  // The browser goes away mid-download: Express destroys the response.
  response.destroy();
  await nextTurn();
  await nextTurn();

  assert.equal(writer.output.destroyed, true, "the archive writer must be stopped");
  assert.deepEqual(cleanups, ["cleaned"]);
});

test("Settings backup export never starts writing when the download is cancelled while preparing", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const cleanups = [];
  let finishPreparing;
  const { handler } = buildHandler(writer, {
    prepare: () =>
      new Promise((resolve) => {
        finishPreparing = () => resolve({ entries: [], trailer: null, cleanup: () => cleanups.push("cleaned") });
      }),
  });

  const handling = handler({}, response);
  response.destroy();
  finishPreparing();
  await handling;

  assert.equal(writer.calls, 0);
  assert.deepEqual(cleanups, ["cleaned"]);
});

test("Settings backup export streams data and ends only after the archive is complete", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const { handler } = buildHandler(writer);

  await handler({}, response);
  writer.write("archive ");
  writer.write("bytes");
  await nextTurn();

  assert.equal(response.writableEnded, false);

  writer.succeed();
  await once(response, "finish");

  assert.equal(Buffer.concat(response.chunks).toString(), "archive bytes");
  assert.equal(response.headers["Content-Type"], "application/gzip");
  assert.match(response.headers["Content-Disposition"], /^attachment; filename="corolla-fix-helper-backup-[0-9TZ-]+\.tar\.gz"$/);
  assert.equal(response.destroyed, false);
});

// ---------------------------------------------------------------------------
// The real thing, over HTTP: the production prepare and archive writer.
// ---------------------------------------------------------------------------

async function serve(handler) {
  const app = express();
  app.get("/backup-export", handler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${port}/backup-export`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

test("a real Settings download is a complete backup that passes the same check as a restore", async () => {
  const bulletin = path.join(process.env.UPLOADS_DIR, "❗️TSB-Engine-Control-1776249517837-ab12cd.pdf");
  fs.writeFileSync(bulletin, "%PDF-1.4 bulletin");
  const recorded = [];
  const app = await serve(createBackupExportHandler({ recordBackup: (backup) => recorded.push(backup), logger: { error() {} } }));
  const downloaded = path.join(tempRoot, "downloaded.tar.gz");

  try {
    await new Promise((resolve, reject) => {
      http
        .get(app.url, (response) => {
          assert.equal(response.statusCode, 200);
          assert.equal(response.headers["content-type"], "application/gzip");
          response.pipe(fs.createWriteStream(downloaded, { flags: "wx" })).on("finish", resolve).on("error", reject);
        })
        .on("error", reject);
    });

    const result = await verifyBackupArchive({ archivePath: downloaded });

    assert.equal(result.inventory.state, "verified");
    assert.ok(
      result.manifest.files.some((file) => file.path === `uploads/${path.basename(bulletin)}`),
      "the emoji-named upload is in the download"
    );
    assert.equal(recorded.length, 1);
  } finally {
    app.close();
    fs.rmSync(bulletin, { force: true });
  }
});

// A real socket can fail in ways no stub does; the time limit turns any hang
// into a failure that names this test instead of a stalled run.
test("a real cancelled download stops reading the uploads and deletes the snapshot", { timeout: 60_000 }, async () => {
  // Incompressible, and larger than the socket buffers, so the browser is
  // gone long before the archive is finished.
  const size = 24 * 1024 * 1024;
  const bigUpload = path.join(process.env.UPLOADS_DIR, "big-scan.pdf");
  fs.writeFileSync(bigUpload, randomBytes(size));
  let workDir = null;
  const recorded = [];
  // Watch the writer's own handle on the big upload: when it was opened, how
  // much was read through it, and whether it was closed.
  const big = { opened: false, bytesRead: 0, closed: false };
  const watchingFs = {
    ...fs,
    promises: {
      ...fs.promises,
      open: async (target, flags) => {
        const handle = await fs.promises.open(target, flags);

        if (!String(target).endsWith("big-scan.pdf")) {
          return handle;
        }

        big.opened = true;
        return {
          stat: () => handle.stat(),
          read: async (...args) => {
            const result = await handle.read(...args);
            big.bytesRead += result.bytesRead;
            return result;
          },
          close: async () => {
            await handle.close();
            big.closed = true;
          },
        };
      },
    },
  };
  const app = await serve(
    createBackupExportHandler({
      prepare: () => {
        const prepared = prepareBackup({ databaseFile: process.env.DATABASE_FILE, uploadsDir: process.env.UPLOADS_DIR, db });
        workDir = prepared.workDir;
        return prepared;
      },
      writeArchive: (options) => writeTarGz({ ...options, fs: watchingFs }),
      recordBackup: (backup) => recorded.push(backup),
      logger: { error() {} },
    })
  );

  try {
    // Leave only once the writer is reading the big upload. Any error before
    // this test cancels the request is a failure, not something to wait out.
    await new Promise((resolve, reject) => {
      let cancelled = false;
      const giveUp = setTimeout(() => {
        request.destroy();
        reject(new Error("the download did not reach the big upload within 30 s"));
      }, 30_000);
      const fail = (error) => {
        if (!cancelled) {
          clearTimeout(giveUp);
          reject(error);
        }
      };
      const request = http.get(app.url, (response) => {
        if (response.statusCode !== 200) {
          fail(new Error(`the download answered ${response.statusCode}, not 200`));
          response.resume();
          return;
        }

        response.on("data", () => {
          if (!cancelled && big.bytesRead > 0) {
            cancelled = true;
            clearTimeout(giveUp);
            request.destroy();
            resolve();
          }
        });
        response.on("end", () => fail(new Error("the download finished before it could be cancelled")));
        response.on("error", fail);
      });
      request.on("error", fail);
    });

    const deadline = Date.now() + 5000;

    while (!big.closed || fs.existsSync(workDir)) {
      if (Date.now() > deadline) {
        assert.fail(`after 5 s: upload closed=${big.closed}, snapshot folder present=${fs.existsSync(workDir)}`);
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.ok(big.opened, "the writer had opened the big upload before the browser left");
    assert.ok(big.bytesRead < size, `it stopped reading early (${big.bytesRead} of ${size} bytes)`);
    assert.ok(workDir, "the snapshot folder was really made");
    assert.deepEqual(recorded, [], "a cancelled download is not a backup");
  } finally {
    app.close();
    fs.rmSync(bigUpload, { force: true });
  }
});

// ---------------------------------------------------------------------------
// "Last backup" bookkeeping. A Settings download goes straight to the browser,
// so the app can only know that the whole archive was sent, never where it was
// saved or whether it can be restored.
// ---------------------------------------------------------------------------

const DOWNLOAD_TIME = new Date("2026-11-10T12:00:00.000Z");

test("a completed Settings download is recorded as a backup whose location the app cannot know", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const recorded = [];
  const { handler } = buildHandler(writer, {
    recordBackup: (backup) => recorded.push(backup),
    now: () => DOWNLOAD_TIME,
  });

  await handler({}, response);
  writer.write("archive bytes");
  writer.succeed();
  await once(response, "finish");

  assert.deepEqual(recorded, [
    {
      createdAt: "2026-11-10T12:00:00.000Z",
      source: "settings",
      archivePath: null,
      archiveBytes: null,
      verification: { state: "not_run", checkedAt: null },
    },
  ]);
});

test("a download that fails after it started is not recorded as a backup", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const recorded = [];
  const { handler } = buildHandler(writer, {
    recordBackup: (backup) => recorded.push(backup),
  });

  await handler({}, response);
  writer.write("partial archive");
  await nextTurn();
  writer.fail(new Error("read failed"));
  await once(response, "close");

  assert.deepEqual(recorded, []);
});

test("a cancelled download is not recorded as a backup", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const recorded = [];
  const { handler } = buildHandler(writer, {
    recordBackup: (backup) => recorded.push(backup),
  });

  await handler({}, response);
  writer.write("partial archive");
  await nextTurn();
  response.destroy();
  await nextTurn();
  await nextTurn();

  assert.deepEqual(recorded, []);
});

test("a failure to save the backup note is logged and never breaks the download", async () => {
  const writer = fakeWriter();
  const response = new FakeResponse();
  const logMessages = [];
  const { handler } = buildHandler(writer, {
    recordBackup: () => {
      throw new Error("disk full");
    },
    logger: { error: (message) => logMessages.push(message) },
  });

  await handler({}, response);
  writer.write("archive bytes");
  writer.succeed();
  await once(response, "finish");

  assert.equal(Buffer.concat(response.chunks).toString(), "archive bytes");
  assert.equal(response.destroyed, false);
  assert.match(logMessages.join("\n"), /disk full/);
});
