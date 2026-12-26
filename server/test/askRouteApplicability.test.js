import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import express from "express";
import request from "supertest";

// Vehicle applicability (N5 P3) through the REAL POST /api/ask route: the real
// Ask core, verifier, citation builder, and response contract, with only
// retrieval and the model's reply injected. Each case asserts the response's
// status, its document-supported claims, its citations, and its applicability
// fields together, because the independent review of PR #210 (2026-11-28)
// found three ways a wrong-engine figure still reached the answer as a bound
// citation, and one where the response named the very engine the manual
// excluded. Every string is SYNTHETIC manual-style text (the repo is public).

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "corolla-fix-helper-ask-applicability-"));
process.env.DATABASE_FILE = path.join(tempRoot, "ask-applicability.db");
process.env.UPLOADS_DIR = path.join(tempRoot, "uploads");
process.env.ASK_EVIDENCE_CONTRACT = "false";
process.env.OPENAI_API_KEY = "";

const { db } = await import("../src/database.js");
const { initializeDatabase } = await import("../src/initDatabase.js");
const { createAskRouter } = await import("../src/routes/ask.js");
const { askQuestionUsingDocuments } = await import("../src/services/aiAnswerService.js");
const { validateAskResponse } = await import("../src/services/askResponseContract.js");
const { ENTRY_SCOPE_VERSION } = await import("../src/services/evidenceApplicability.js");

initializeDatabase();

after(() => {
  if (typeof db.close === "function") {
    db.close();
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

const OWNER_2ZR = { engineCode: "2ZR-FE", buildPlant: null, transmissionCode: null, hasVsc: null, hasSmartKey: null };

function chunkOf(chunkText, overrides = {}) {
  return {
    chunkId: 1,
    documentId: 7,
    documentTitle: "Engine Manual",
    originalFilename: "engine-manual.pdf",
    pageNumber: 3,
    chunkIndex: 0,
    chunkText,
    retrievalMode: "hybrid",
    semanticScore: 0.9,
    totalQueryTerms: 4,
    chunkMatchedTerms: 4,
    ...overrides,
  };
}

/**
 * Ask one question through the route. `scopes` maps chunk id to its stored
 * entry scope, as chunkEntryScopeService would load it.
 */
async function ask({ chunkText, claim, quote, profile = OWNER_2ZR, scopes = new Map() }) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/ask",
    createAskRouter({
      askQuestion: (question, options) =>
        askQuestionUsingDocuments(question, {
          ...options,
          isAiConfigured: true,
          evidenceContract: true,
          includeMetrics: false,
          isSourceAvailable: () => true,
          retrieveChunks: async () => [chunkOf(chunkText)],
          generateEvidenceAnswer: async () => ({
            documentSupported: [{ claim, sourceId: "S1", evidenceQuote: quote }],
            generalGuidance: [],
            gaps: [],
          }),
          loadApplicabilityProfile: () => profile,
          loadEntryScopes: () => scopes,
        }),
    })
  );

  const response = await request(app).post("/api/ask").send({ question: "What is the oil drain plug torque?" });
  assert.equal(response.status, 200);
  const contract = validateAskResponse(response.body);
  assert.ok(contract.ok, `response contract: ${contract.errors.join("; ")}`);
  return response.body;
}

/** A refused claim: nothing document-backed, no citation, a gap saying why. */
function assertRefused(body, gapPattern) {
  assert.equal(body.status, "not_found");
  assert.deepEqual(body.evidence.documentSupported, []);
  assert.deepEqual(body.citations, []);
  assert.ok(
    body.evidence.gaps.some((gap) => gapPattern.test(gap)),
    `no gap matching ${gapPattern}: ${JSON.stringify(body.evidence.gaps)}`
  );
}

/** An accepted claim, bound to its citation, with the applicability shown. */
function assertAccepted(body, applicability) {
  assert.equal(body.status, "answered");
  assert.equal(body.evidence.documentSupported.length, 1);
  assert.equal(body.citations.length, 1);
  assert.equal(body.evidence.documentSupported[0].evidenceId, body.citations[0].evidenceId);
  assert.deepEqual(body.evidence.documentSupported[0].applicability, applicability);
}

const NOT_STATED = { verdict: "not_stated", engine: null, excludedEngine: null };

// ---- Review finding 1: a passing engine reference is not a row label ----

test("review 1: an engine named in passing does not hand the next figure to that engine", async () => {
  // The reviewer's reproduction. "the 2ZR-FE" is a comparison, not a label, so
  // the 40 N*m after it is still inside the 2AZ-FE row's stretch -- or at best
  // unclear. Either way it must not verify as the owner's.
  const body = await ask({
    chunkText: "2AZ-FE engine: Oil drain plug 37 N*m. Use the same tool as the 2ZR-FE. Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertRefused(body, /does not make clear which engine/);
});

test("review 1 control: a real 2ZR-FE row label still verifies as the owner's", async () => {
  const body = await ask({
    chunkText: "2AZ-FE engine: Oil drain plug 37 N*m. 2ZR-FE engine: Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertAccepted(body, { verdict: "applies", engine: "2ZR-FE", excludedEngine: null });
});

test("review 1 control: an unmarked figure with no engine anywhere is still kept", async () => {
  const body = await ask({
    chunkText: "Install a new gasket. Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertAccepted(body, NOT_STATED);
});

// ---- Review finding 2: an engine the claim names is always compared ----

test("review 2: a claim naming another engine after '1.8L' is not exempt", async () => {
  const body = await ask({
    chunkText: "Oil drain plug 40 N*m",
    claim: "For the 1.8L (2AZ-FE), the oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertRefused(body, /does not say which engine/);
});

test("review 2: a claim naming another engine is refused against that engine's own row's neighbour", async () => {
  const body = await ask({
    chunkText: "2ZR-FE engine: Oil drain plug 40 N*m",
    claim: "For the 1.8L (2AZ-FE), the oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertRefused(body, /another engine/);
});

test("review 2 control: the car's own designation '1.8L (2ZR-FE)' in a claim still names the car", async () => {
  const body = await ask({
    chunkText: "Install a new gasket. Oil drain plug 40 N*m",
    claim: "For the 1.8L (2ZR-FE), the oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertAccepted(body, NOT_STATED);
});

// ---- Review finding 3: an exclusion never names the excluded engine ----

test("review 3: 'Except 2AZ-FE' is accepted unconfirmed and names 2AZ-FE only as excluded", async () => {
  const body = await ask({
    chunkText: "<Except 2AZ-FE> Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertAccepted(body, { verdict: "not_stated", engine: null, excludedEngine: "2AZ-FE" });
});

test("review 3 control: 'Except 2ZR-FE' is still the other engine's figure", async () => {
  const body = await ask({
    chunkText: "<Except 2ZR-FE> Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
  });
  assertRefused(body, /another engine/);
});

// ---- Review finding 4: a wrong-engine heading inside the quote ----

test("review 4: quoting the wrong-engine heading with the instruction does not let it through", async () => {
  const chunkText = "<2AZ-FE> Tighten the cover securely.";
  for (const quote of ["Tighten the cover securely.", "<2AZ-FE> Tighten the cover securely."]) {
    const body = await ask({ chunkText, claim: "Tighten the cover securely.", quote });
    assertRefused(body, /another engine/);
  }
});

test("review 4: a quote spanning the owner's step and another engine's step is refused", async () => {
  const body = await ask({
    chunkText: "(for 2ZR-FE) Tighten the cover bolts securely in a crisscross pattern. (for 2AZ-FE) Tighten the cover by hand.",
    claim: "Tighten the cover securely, then by hand.",
    quote: "(for 2ZR-FE) Tighten the cover bolts securely in a crisscross pattern. (for 2AZ-FE) Tighten the cover by hand.",
  });
  assertRefused(body, /does not make clear which engine/);
});

test("review 4 control: the owner's heading quoted with its instruction still verifies", async () => {
  const body = await ask({
    chunkText: "<2ZR-FE> Tighten the cover securely.",
    claim: "Tighten the cover securely.",
    quote: "<2ZR-FE> Tighten the cover securely.",
  });
  assertAccepted(body, { verdict: "applies", engine: "2ZR-FE", excludedEngine: null });
});

// ---- Review finding 6 (metadata): a stored scope is checked value by value ----

test("stored scope: a current-version scope with a value the tagger never writes is ignored", async () => {
  // "except BANANA" would read as applying to every engine, including the
  // owner's. A value the tagger cannot write is unreadable, so the chunk is
  // read on its own text: no engine, so not_stated -- never applies.
  const body = await ask({
    chunkText: "Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
    scopes: new Map([
      [
        1,
        {
          scopeAtStart: JSON.stringify({ engine: { value: "BANANA", exclude: true, kind: "inline_for" }, plant: null }),
          scopeVersion: ENTRY_SCOPE_VERSION,
        },
      ],
    ]),
  });
  assertAccepted(body, NOT_STATED);
});

test("stored scope control: a well-formed current 2AZ-FE scope still refuses an unmarked figure", async () => {
  const body = await ask({
    chunkText: "Oil drain plug 40 N*m",
    claim: "The oil drain plug torque is 40 N*m.",
    quote: "Oil drain plug 40 N*m",
    scopes: new Map([
      [
        1,
        {
          scopeAtStart: JSON.stringify({ engine: { value: "2AZ-FE", exclude: false, kind: "inline_for" }, plant: null }),
          scopeVersion: ENTRY_SCOPE_VERSION,
        },
      ],
    ]),
  });
  assertRefused(body, /another engine, 2AZ-FE/);
});
