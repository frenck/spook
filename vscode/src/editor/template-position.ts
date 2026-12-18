import { parseDocument, visit } from "yaml";

const entityCall =
  /\b(?:states|state_attr|is_state|is_state_attr|has_value|is_hidden_entity)\s*\(\s*$/;

// Only the opening quote of the first argument qualifies. In particular,
// a string that happens to contain "states('...')" is not a call.
function startsEntity(prefix: string) {
  let close = "";
  let quote = "";
  for (let i = 0; i < prefix.length; i++) {
    const pair = prefix.slice(i, i + 2);
    if (!close) {
      if (pair === "{#") close = "#}";
      else if (pair === "{{") close = "}}";
      else if (pair === "{%") {
        if (/^\{%[-+]?\s*raw\s*[-+]?%\}/.test(prefix.slice(i))) {
          close = "endraw";
        } else close = "%}";
      } else continue;
      i++;
    } else if (close === "endraw") {
      if (
        pair === "{%" &&
        /^\{%[-+]?\s*endraw\s*[-+]?%\}/.test(prefix.slice(i))
      )
        close = "%}";
    } else if (quote) {
      if (prefix[i] === "\\") i++;
      else if (prefix[i] === quote) quote = "";
    } else if (pair === close) {
      close = "";
      i++;
    } else if (close !== "#}" && (prefix[i] === "'" || prefix[i] === '"')) {
      if (i === prefix.length - 1) {
        const call = entityCall.exec(prefix.slice(0, i));
        return !!call && !/[.|]\s*$/.test(prefix.slice(0, call.index));
      }
      quote = prefix[i];
    }
  }
  return false;
}

export function templatePosition(text: string, cursor: number) {
  let start = cursor;
  let end = cursor;
  while (start && /[a-z0-9_.]/.test(text[start - 1])) start--;
  if (text[start - 1] !== "'" && text[start - 1] !== '"') return;
  while (end < text.length && /[a-z0-9_.]/.test(text[end])) end++;
  const doc = parseDocument(text, { stringKeys: true });
  let found = false;
  visit(doc, {
    Scalar(key, node) {
      if (
        key === "key" ||
        !node.range ||
        node.range[0] >= start ||
        node.range[1] < end
      )
        return;
      let prefix = text.slice(node.range[0], start);
      // Decode delimiters only in the prefix. The replacement offsets
      // stay in the original YAML, even after emoji or escaped quotes.
      if (node.type === "QUOTE_SINGLE")
        prefix = prefix.slice(1).replaceAll("''", "'");
      if (node.type === "QUOTE_DOUBLE")
        prefix = prefix.slice(1).replace(/\\(["\\])/g, "$1");
      if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED") {
        if (!prefix.includes("\n")) return;
        prefix = prefix.slice(prefix.indexOf("\n") + 1);
      }
      found = startsEntity(prefix);
      return visit.BREAK;
    },
  });
  if (found) return { start, end, kind: "entity" as const };
}
