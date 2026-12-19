import { parseDocument, visit } from "yaml";

const jinja = /\{[{%#]/;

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
        found = { start, end, value: node.value };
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
  if (!jinja.test(trimmed)) return;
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
