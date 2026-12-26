// A Content-Disposition header (RFC 6266) that is always plain ASCII.
//
// Node refuses any header value holding a character above U+00FF (it throws
// ERR_INVALID_CHAR), so a stored PDF named with an em dash or "❗️" made its
// download route answer 500 before a byte was sent. Browsers read a
// non-ASCII name from the RFC 8187 `filename*` parameter; the quoted
// `filename` is a fallback for clients that do not, and it is reduced to
// characters that cannot end the quoted string or start a new header.

// RFC 8187 attr-char: everything else in `filename*` is percent-encoded.
// encodeURIComponent leaves ' ( ) * alone, which attr-char does not allow.
const NOT_ATTR_CHAR = /['()*]/g;

/**
 * The quoted fallback: printable ASCII only, with `"` and `\` (which could end
 * or escape the quoted string) and `%` (which some browsers decode in this
 * parameter) replaced too. One `_` per character, so an emoji is one `_`.
 */
function asciiFallback(name) {
  let out = "";

  for (const character of name) {
    const code = character.codePointAt(0) ?? 0;
    out += code >= 0x20 && code <= 0x7e && character !== '"' && character !== "\\" && character !== "%" ? character : "_";
  }

  return out;
}

/**
 * @param {{ type?: "inline" | "attachment", fileName?: string | null, fallbackName?: string | null }} options
 *   `fileName` is the name the browser should show (carried in `filename*`);
 *   `fallbackName`, if given, is what the quoted `filename` is made from.
 * @returns {string}
 */
export function formatContentDisposition({ type = "inline", fileName, fallbackName = fileName }) {
  // toWellFormed turns a lone surrogate into U+FFFD, where encodeURIComponent
  // would throw.
  const name = String(fileName || fallbackName || "download").toWellFormed();
  const fallback = asciiFallback(String(fallbackName || name).toWellFormed());
  const encoded = encodeURIComponent(name).replace(
    NOT_ATTR_CHAR,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );

  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
