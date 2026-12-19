import { visit } from "yaml";
import { configurationYaml, type ConfigurationDocument } from "../sections.ts";

export const tokenTypes = [
  "comment",
  "operator",
  "keyword",
  "enumMember",
  "number",
  "function",
  "variable",
  "string",
] as const;
type Token = {
  start: number;
  length: number;
  type: (typeof tokenTypes)[number];
};

const maxTokens = 50_000;
const keyword =
  /^(?:if|elif|else|endif|for|endfor|set|endset|do|break|continue|macro|endmacro|call|endcall|filter|endfilter|raw|endraw|block|endblock|from|import|include|as|with|endwith|extends|recursive)$/;

function classify(word: string, filter: boolean, call: boolean): Token["type"] {
  if (/^['"\\]/.test(word)) return "string";
  if (/^\d/.test(word)) return "number";
  if (keyword.test(word)) return "keyword";
  if (/^(?:true|false|none)$/i.test(word)) return "enumMember";
  if (/^(?:and|or|not|in|is)$|^[^_\p{ID_Start}]/u.test(word)) return "operator";
  return filter || call ? "function" : "variable";
}

// Match against the original scalar so YAML quoting and folded lines retain
// their UTF-16 offsets. Never carry an unfinished expression to another value.
function scan(source: string, base: number, tokens: Token[]) {
  const open = /(?<!\$)\{\{[-+]?|\{%[-+]?|\{#/g;
  const word =
    /''(?:[^'\\]|\\.)+''|'(?:[^'\\]|\\.)*'|\\"[^"\n]*?\\"|"(?:[^"\\]|\\.)*"|[_\p{ID_Start}][_\p{ID_Continue}]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\S/gu;
  function emit(start: number, value: string, type: Token["type"]) {
    for (const line of value.matchAll(/[^\r\n]+/g)) {
      if (tokens.length >= maxTokens) return;
      tokens.push({
        start: base + start + line.index,
        length: line[0].length,
        type,
      });
    }
  }
  let match;
  while ((match = open.exec(source))) {
    if (match[0] === "{#") {
      const end = source.indexOf("#}", open.lastIndex);
      open.lastIndex = end < 0 ? source.length : end + 2;
      emit(match.index, source.slice(match.index, open.lastIndex), "comment");
      continue;
    }
    const close = match[0][1] === "%" ? "%}" : "}}";
    emit(match.index, match[0], "operator");
    word.lastIndex = open.lastIndex;
    let filter = false;
    let depth = 0;
    for (;;) {
      if (tokens.length >= maxTokens) return;
      const part = word.exec(source);
      if (!part) return;
      const [value] = part;
      if (!depth && source.startsWith(close, part.index)) {
        emit(part.index, close, "operator");
        open.lastIndex = part.index + 2;
        break;
      }
      if (value === "{") depth++;
      if (value === "}" && depth) depth--;
      if (!/^[.,:()[\]]$/.test(value))
        emit(
          part.index,
          value,
          classify(value, filter, /^\s*\(/.test(source.slice(word.lastIndex))),
        );
      filter = value === "|";
    }
  }
}

export function templateTokens(doc: ConfigurationDocument) {
  const text = doc.getText();
  const tokens: Token[] = [];
  if (text.length > 1_000_000 || !/\{[{%#]/.test(text)) return tokens;
  visit(configurationYaml(doc), {
    Scalar(key, node) {
      if (tokens.length >= maxTokens) return visit.BREAK;
      if (key === "key" || node.tag || !node.range || node.type === "PLAIN")
        return;
      let [start, end] = node.range;
      if (node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE") {
        if (text[end - 1] === text[start]) end--;
        start++;
      } else {
        start = text.indexOf("\n", start) + 1;
        if (!start) return;
      }
      scan(text.slice(start, end), start, tokens);
    },
  });
  return tokens;
}
