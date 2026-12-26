// Integrations put their own words in front, like wifi_password or X-API-Key.
const keys =
  "(?:[\\w-]*[_-])?(?:password|passwd|passphrase|api[_-]?key|secret|(?:access|refresh)?token|authorization)";

const valueBeside = new RegExp(
  `(?:^|[\\s{,])["']?${keys}["']?[ \\t]*[:=][ \\t]*` +
    `(?![ \\t]|!secret(?:\\s|$)|!input(?:\\s|$)|#)\\S`,
  "im",
);

// YAML lets a value start on a later, deeper line. A mapping or list there
// holds settings, like a blueprint input called "token", not a credential.
const valueBelow = new RegExp(
  `^([ \\t]*)(?:- +)*["']?${keys}["']?[ \\t]*:` +
    // The rest of this line, blank lines and comments.
    `(?:[ \\t]*(?:#[^\\r\\n]*)?\\r?\\n)+` +
    `\\1[ \\t]+(?![ \\t]|[#[]|-[ \\t]|!(?:secret|input)(?:\\s|$))` +
    `(?!(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|[^"'\\s][^#\\r\\n]*?)[ \\t]*:(?:\\s|$))\\S`,
  "im",
);

// YAML lets a quoted text write any character by its number.
const escaped = /\\(?:x|u00|U000000)([\da-fA-F]{2})/g;

// YAML lets a key stand on a line of its own, with its value after a colon on a
// later one: `? password`, and then `: example`.
const keyOnItsOwn =
  /^([ \t]*(?:- +)*)\?[ \t]+(["']?[\w-]+["']?)(?:[ \t]*(?:#[^\r\n]*)?\r?\n)+[ \t]*:/gm;

export function possibleCredential(written: string) {
  const text = written
    .replace(escaped, (_, code: string) =>
      String.fromCharCode(parseInt(code, 16)),
    )
    .replace(keyOnItsOwn, "$1$2:");
  // Screen before transport. Server-side checks happen after socket logging.
  return (
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}|\bgh[pousr]_[A-Za-z0-9]{36,}|https?:\/\/[^\s/@]+:[^\s/@]+@/i.test(
      text,
    ) ||
    valueBeside.test(text) ||
    valueBelow.test(text)
  );
}
