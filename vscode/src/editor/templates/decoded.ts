import { type Scalar, visit } from "yaml";

import type { CompletionSource } from "../completion/source.ts";
import { parseWith } from "../yaml/parse.ts";

const jinja = /\{[{%#]/;

// The YAML of a section. Linked projections stop just before the line break
// separating two sections. Restore that break for chomping, without reading
// sibling YAML into the parser or changing the offsets of the selected text.
export function sectionText(
  source: CompletionSource,
  document: { getText(): string },
) {
  const { text, start } = source;
  if (!source.documentEntities || !source.kind) return text;
  const end = start + text.length;
  const next = document.getText().slice(end, end + 2);
  return text + (/^\r?\n/.exec(next)?.[0] ?? "");
}

// A final indentation-only line may or may not contain actual content.
// Count breaks after the last non-space character to avoid stripping a
// real break from a scalar ending in blank lines.
function trailingBreaks(text: string) {
  let count = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === "\n") count++;
    else if (text[i] !== " " && text[i] !== "\r") break;
  }
  return count;
}

// What a template in here reads as in Home Assistant.
export function templateValue(text: string, node: Scalar) {
  const { value, type, range } = node;
  if (typeof value !== "string" || !range || !jinja.test(value)) return;
  // The JS YAML parser adds a newline to unterminated block content.
  // Home Assistant preserves the absence of that final line break.
  if (
    (type === "BLOCK_FOLDED" || type === "BLOCK_LITERAL") &&
    range[1] === text.length &&
    value.endsWith("\n") &&
    !text.endsWith("\n") &&
    trailingBreaks(value) > trailingBreaks(text)
  )
    return value.slice(0, -1);
  return value;
}

// Match decoded tokens to their original UTF-16 offsets. YAML may have
// folded whitespace or doubled quotes. Decline other escapes if uncertain.
export function scalarOffsets(text: string, node: Scalar, decoded: string) {
  if (!node.range) return;
  let [i, end] = node.range;
  const single = node.type === "QUOTE_SINGLE";
  const double = node.type === "QUOTE_DOUBLE";
  if (single || double) {
    i++;
    end--;
  }
  if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED")
    i = text.indexOf("\n", i) + 1;
  const result: number[] = [];
  for (let at = 0; at < decoded.length; at++) {
    if (/\s/.test(decoded[at])) continue;
    while (i < end && /\s/.test(text[i])) i++;
    if (i >= end) return;
    result[at] = i;
    if (single && text[i] === "'" && text[i + 1] === "'") i++;
    else if (double && text[i] === "\\") {
      if (!/["\\]/.test(text[i + 1])) return;
      i++;
    }
    if (text[i++] !== decoded[at]) return;
  }
  return result;
}

// Read the scalar itself. Reconstructing it from source lines loses YAML
// folding, escaped quotes, indentation indicators and final newlines.
export function decodedTemplate(text: string, offset: number) {
  const doc = parseWith(text, { logLevel: "silent" });
  if (doc.errors.length) return;
  let found: { start: number; end: number; value: string } | undefined;
  visit(doc, {
    Scalar(key, node) {
      if (key === "key" || node.tag || !node.range) return;
      const [start, end] = node.range;
      if (start > offset || offset >= end) return;
      const value = templateValue(text, node);
      if (value !== undefined) {
        found = { start, end, value };
        return visit.BREAK;
      }
    },
  });
  return found;
}

// A whole YAML scalar is decoded. An explicit Jinja fragment is literal,
// even when its surrounding YAML is temporarily incomplete.
export function selectedTemplate(text: string, start: number, end: number) {
  if (start < 0 || start >= end || end > text.length) return;
  const raw = text.slice(start, end);
  const trimmed = raw.trim();
  // Double-quoted YAML can encode the opening braces as hex or Unicode escapes.
  if (!jinja.test(trimmed) && !trimmed.startsWith('"')) return;
  const first = start + raw.length - raw.trimStart().length;
  const scalar = decodedTemplate(text, first);
  if (
    scalar &&
    scalar.start === first &&
    text.slice(first, scalar.end).trimEnd() === trimmed
  )
    return scalar.value;
  if (/^\{[{%#]/.test(trimmed) && /[}%#]\}$/.test(trimmed)) return raw;
}
