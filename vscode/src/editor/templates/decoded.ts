import { parseDocument, visit } from "yaml";
import type { CompletionSource } from "../completion/source.ts";

const jinja = /\{[{%#]/;

// Linked projections stop just before the line break separating two
// sections. Restore that break for chomping, without reading sibling YAML
// into the parser or changing the offsets of the selected text.
export function templateText(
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

// Read the scalar itself. Reconstructing it from source lines loses YAML
// folding, escaped quotes, indentation indicators and final newlines.
export function decodedTemplate(text: string, offset: number) {
  const doc = parseDocument(text, { logLevel: "silent", prettyErrors: false });
  if (doc.errors.length) return;
  let found: { start: number; end: number; value: string } | undefined;
  visit(doc, {
    Scalar(key, node) {
      if (
        key === "key" ||
        node.tag ||
        !node.range ||
        typeof node.value !== "string" ||
        !jinja.test(node.value)
      )
        return;
      const [start, end] = node.range;
      if (start <= offset && offset < end) {
        let value = node.value;
        // The JS YAML parser adds a newline to unterminated block content.
        // Home Assistant preserves the absence of that final line break.
        if (
          (node.type === "BLOCK_FOLDED" || node.type === "BLOCK_LITERAL") &&
          end === text.length &&
          value.endsWith("\n") &&
          !text.endsWith("\n") &&
          trailingBreaks(value) > trailingBreaks(text)
        )
          value = value.slice(0, -1);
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
