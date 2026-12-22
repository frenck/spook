import { isMap, parseDocument, visit } from "yaml";
import { variablesIn } from "../../variables/variable-scope.ts";

// Statement bodies may contain snippets, but never start another tag in
// an unfinished expression, statement, comment, or raw block.
export function betweenTags(text: string) {
  const opening = /\{[#{%]/g;
  let match;
  while ((match = opening.exec(text))) {
    const start = opening.lastIndex;
    if (match[0] === "{#") {
      const end = text.indexOf("#}", start);
      if (end < 0) return false;
      opening.lastIndex = end + 2;
      continue;
    }
    const close = match[0] === "{{" ? "}}" : "%}";
    let quote = "";
    let braces = 0;
    let i = start;
    for (; i < text.length; i++) {
      const char = text[i];
      if (quote) {
        if (char === "\\") i++;
        else if (char === quote) quote = "";
      } else if (char === "'" || char === '"') quote = char;
      else if (!braces && text.startsWith(close, i)) break;
      else if (char === "{") braces++;
      else if (char === "}") braces--;
    }
    if (i >= text.length) return false;
    opening.lastIndex = i + 2;
    if (close === "%}" && /^[-+]?\s*raw\s*[-+]?$/.test(text.slice(start, i))) {
      const end = /\{%[-+]?\s*endraw\s*[-+]?%\}/g;
      end.lastIndex = opening.lastIndex;
      if (!end.test(text)) return false;
      opening.lastIndex = end.lastIndex;
    }
  }
  return true;
}

export function snippetPosition(
  text: string,
  offset: number,
  kind: "automation" | "script",
) {
  if (offset < 0 || offset > text.length) return false;
  // A trailing blank line may be outside the YAML node. Probe its actual
  // indentation with one character so a dedented sibling cannot match.
  const doc = parseDocument(text.slice(0, offset) + "x" + text.slice(offset), {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    !isMap(root) ||
    !variablesIn(root, offset, kind).length
  )
    return false;
  let found = false;
  visit(root, {
    Scalar(key, node) {
      if (
        key === "key" ||
        node.tag ||
        !node.range ||
        (node.type !== "BLOCK_LITERAL" && node.type !== "BLOCK_FOLDED")
      )
        return;
      const [start, end] = node.range;
      if (offset <= start || offset >= end) return;
      const header = text.indexOf("\n", start);
      found =
        header >= 0 &&
        header < offset &&
        betweenTags(text.slice(header + 1, offset));
      return visit.BREAK;
    },
  });
  return found;
}
