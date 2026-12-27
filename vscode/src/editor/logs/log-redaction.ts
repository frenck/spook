import {
  redact,
  redacted,
  redactedLength,
  secretName,
  withoutHidden,
} from "../diagnostics/redaction.ts";

// A private key of 8192 bits has about a hundred lines.
const longestKey = 120;
// A value in quotes that never close would otherwise hide the rest of the log.
const longestValue = 20;

const keyStart = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const keyEnd = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const keyPart = /[A-Za-z0-9+/=]{16,}/g;

// The name of a secret, with its value on the next line. There can be a sign in
// between, for a list or for a text of several lines.
const nameAtEnd = new RegExp(
  secretName + "[\"']?\\s{0,8}[:=]\\s{0,8}(?:[|>][+-]?\\d?|[[{])?\\s{0,8}$",
  "i",
);
// The name of a secret, with a quote that does not close on the same line.
const openQuote = new RegExp(
  secretName + "[\"']?\\s{0,8}[:=]\\s{0,8}([\"'])(?:(?!\\1)[^\\\\]|\\\\.)*$",
  "i",
);

type Quote = { sign: "'" | '"'; linesLeft: number };
const restOfQuote = {
  "'": /^(?:[^'\\]|\\.)*'/,
  '"': /^(?:[^"\\]|\\.)*"/,
};

const indentOf = (line: string) => line.length - line.trimStart().length;
const hidden = (line: string) => line.slice(0, indentOf(line)) + redacted;
const isOneWord = (line: string) => /^\s*\S+\s*$/.test(line);
const looksLikeKey = (line: string) =>
  isOneWord(line) || line.includes(redacted) || line.search(keyPart) >= 0;

// In a private key, a line is part of it. Something else can write to the same
// log in between, and an app can put the time in front of every line.
function hideKeyLine(line: string) {
  return isOneWord(line) ? hidden(line) : line.replace(keyPart, redacted);
}

// Takes the secrets out of a log. Each line goes through `redact`, which looks
// at one text at a time. This knows about the secrets that go on after a line.
class LogRedaction {
  private readonly lines: string[] = [];
  private keyLinesLeft = 0;
  private quote: Quote | undefined;
  // How far the line with the name of a secret was indented.
  private named: { indent: number; first: boolean } | undefined;

  add(line: string) {
    this.lines.push(this.clean(line));
  }

  get text() {
    return this.lines.join("\n");
  }

  private clean(line: string): string {
    if (this.keyLinesLeft || keyStart.test(line) || keyEnd.test(line))
      return this.inKey(line);
    if (this.quote) return this.inQuote(line, this.quote);
    if (this.belongsToName(line)) return hidden(line);

    const unclosed = openQuote.exec(line);
    if (unclosed)
      this.quote = {
        sign: unclosed[1] as Quote["sign"],
        linesLeft: longestValue,
      };
    else if (nameAtEnd.test(line))
      this.named = { indent: indentOf(line), first: true };

    const cut = line.length > redactedLength ? "…" : "";
    return redact(line) + cut;
  }

  private inKey(line: string): string {
    const start = keyStart.exec(line);
    const end = keyEnd.exec(line);
    if (end) {
      const isWhole = !!start && start.index < end.index;
      if (!isWhole && !this.keyLinesLeft) this.hideStartOfKey();
      this.keyLinesLeft = 0;
      const before = isWhole ? redact(line.slice(0, start.index)) : "";
      const after = line.slice(end.index + end[0].length);
      return before + redacted + this.clean(after);
    }
    if (start) {
      this.keyLinesLeft = longestKey;
      return redact(line.slice(0, start.index)) + redacted;
    }
    this.keyLinesLeft--;
    return hideKeyLine(redact(line));
  }

  // The log starts in the middle of a key, so only its end says what it was.
  // The last line of a key can be short, so that one always goes.
  private hideStartOfKey() {
    const { lines } = this;
    const last = lines.length - 1;
    for (let index = last; index > last - longestKey && index >= 0; index--) {
      const line = lines[index];
      if (index < last && !looksLikeKey(line)) return;
      lines[index] = hideKeyLine(line);
    }
  }

  private inQuote(line: string, quote: Quote) {
    const end = restOfQuote[quote.sign].exec(line);
    if (!end && --quote.linesLeft) return redacted;
    this.quote = undefined;
    return redacted + (end ? redact(line.slice(end[0].length)) : "");
  }

  // The value is a word of its own, a list, or everything that is indented
  // further.
  private belongsToName(line: string) {
    const { named } = this;
    if (!named || !line.trim()) return false;
    const depth = indentOf(line) - named.indent;
    const belongs =
      depth > 0 ||
      (named.first && isOneWord(line)) ||
      (depth === 0 && line.trimStart().startsWith("- "));
    named.first = false;
    if (!belongs) this.named = undefined;
    return belongs;
  }
}

export function redactLog(text: string) {
  const redaction = new LogRedaction();
  for (const line of withoutHidden(text).split("\n")) redaction.add(line);
  return redaction.text;
}
