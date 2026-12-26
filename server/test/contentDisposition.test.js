import assert from "node:assert/strict";
import { validateHeaderValue } from "node:http";
import test from "node:test";

import { formatContentDisposition } from "../src/utils/contentDisposition.js";

// Node refuses any header value holding a character above U+00FF (it throws
// ERR_INVALID_CHAR), which is how a stored name with an em dash or "❗️" made
// GET /api/documents/:id/file answer 500. The header must be pure ASCII: a
// quoted `filename` fallback that cannot break out of its quotes, and the
// real name in an RFC 8187 `filename*` parameter.

const filenameStar = (header) => /filename\*=UTF-8''([^;]*)$/.exec(header)?.[1];
const fallback = (header) => /; filename="([^"]*)"/.exec(header)?.[1];

test("an ASCII name keeps the header shape it always had", () => {
  assert.equal(
    formatContentDisposition({ type: "inline", fallbackName: "brake-1776-ab12cd.pdf", fileName: "brake.pdf" }),
    "inline; filename=\"brake-1776-ab12cd.pdf\"; filename*=UTF-8''brake.pdf"
  );
});

test("an emoji with its variation selector, and an em dash, are carried in filename* and replaced in the fallback", () => {
  const header = formatContentDisposition({
    type: "inline",
    fallbackName: "❗️TSB-Fuel-1776-ab.pdf",
    fileName: "❗️TSB-Fuel — Wiring.pdf",
  });

  assert.equal(fallback(header), "__TSB-Fuel-1776-ab.pdf");
  assert.equal(filenameStar(header), "%E2%9D%97%EF%B8%8FTSB-Fuel%20%E2%80%94%20Wiring.pdf");
  assert.equal(decodeURIComponent(filenameStar(header)), "❗️TSB-Fuel — Wiring.pdf");
});

test("an astral character is one replacement in the fallback, not two", () => {
  const header = formatContentDisposition({ type: "attachment", fileName: "car-\u{1F697}.pdf" });

  assert.equal(fallback(header), "car-_.pdf");
  assert.match(header, /^attachment; /);
});

test("quotes, backslashes, percent signs, and control characters cannot escape the fallback or add a header", () => {
  const hostile = 'evil"; filename="x.exe\\ 100%\r\nSet-Cookie: a=b\t.pdf';
  const header = formatContentDisposition({ type: "inline", fileName: hostile });

  assert.equal(fallback(header), "evil_; filename=_x.exe_ 100___Set-Cookie: a=b_.pdf");
  // One quoted fallback with no quote or backslash inside, then filename* in RFC 8187 attr-chars.
  assert.match(header, /^(inline|attachment); filename="[^"\\]*"; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]*$/);
  assert.doesNotMatch(header, /[\r\n]/);
  assert.equal(decodeURIComponent(filenameStar(header)), hostile);
});

test("characters RFC 8187 does not allow unescaped are percent-encoded in filename*", () => {
  const header = formatContentDisposition({ type: "inline", fileName: "it's (front)*.pdf" });

  assert.equal(filenameStar(header), "it%27s%20%28front%29%2A.pdf");
});

test("a lone surrogate does not throw; it becomes U+FFFD", () => {
  const header = formatContentDisposition({ type: "inline", fileName: "\ud800broken.pdf" });

  assert.equal(filenameStar(header), "%EF%BF%BDbroken.pdf");
  assert.equal(fallback(header), "_broken.pdf");
});

test("an empty name still produces a usable header", () => {
  assert.equal(
    formatContentDisposition({ type: "inline", fileName: "" }),
    "inline; filename=\"download\"; filename*=UTF-8''download"
  );
});

test("every header it makes is plain printable ASCII that Node accepts", () => {
  const samples = [];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);

  for (let i = 0; i < 500; i += 1) {
    let name = "";

    for (let j = 0; j < 1 + (next() % 40); j += 1) {
      const pick = next() % 5;
      const codePoint =
        pick === 0 ? next() % 0x80 : pick === 1 ? 0x80 + (next() % 0x780) : pick === 2 ? 0x2000 + (next() % 0x6000) : pick === 3 ? 0x1f300 + (next() % 0x300) : 0xd800 + (next() % 0x800);
      name += String.fromCodePoint(codePoint);
    }

    samples.push(name);
  }

  for (const name of samples) {
    const header = formatContentDisposition({ type: "inline", fileName: name, fallbackName: name });

    assert.match(header, /^[\x20-\x7e]+$/, JSON.stringify(name));
    assert.doesNotThrow(() => validateHeaderValue("Content-Disposition", header));
    assert.equal(decodeURIComponent(filenameStar(header)), name.toWellFormed());
  }
});
