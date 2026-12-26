import { visit } from "yaml";

import { type ConfigurationDocument, configurationYaml } from "../sections.ts";
import { markdownFields, markdownTokens, markdownTypes } from "./markdown.ts";

export const tokenTypes = [
  "comment",
  "operator",
  "keyword",
  "enumMember",
  "number",
  "function",
  "variable",
  "string",
  ...markdownTypes,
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

export function templateTokens(doc: ConfigurationDocument, domain?: string) {
  const text = doc.getText();
  const tokens: Token[] = [];
  if (text.length > 1_000_000) return tokens;
  const markdown = /markdown|description|persistent_notification/.test(text);
  if (!markdown && !/\{[{%#]/.test(text)) return tokens;
  const yaml = configurationYaml(doc);
  const fields = markdown
    ? markdownFields(yaml.contents, doc, domain)
    : undefined;
  visit(yaml, {
    Scalar(key, node) {
      if (tokens.length >= maxTokens) return visit.BREAK;
      if (key === "key" || node.tag || !node.range) return;
      const markdown = fields?.has(node);
      if (node.type === "PLAIN" && !markdown) return;
      let [start, end] = node.range;
      if (node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE") {
        if (text[end - 1] === text[start]) end--;
        start++;
      } else if (node.type !== "PLAIN") {
        start = text.indexOf("\n", start) + 1;
        if (!start) return;
      }
      const source = text.slice(start, end);
      if (!markdown) return scan(source, start, tokens);

      for (const token of highlightedMarkdown(source, start)) {
        if (tokens.length >= maxTokens) return visit.BREAK;
        tokens.push(token);
      }
    },
  });
  return tokens;
}

// Semantic ranges must be ordered and disjoint. A template inside a heading
// or code block owns its tokens even inside a Markdown span.
function* highlightedMarkdown(source: string, start: number): Generator<Token> {
  const jinja: Token[] = [];
  scan(source, start, jinja);
  let i = 0;
  let previousEnd = start;
  for (const part of markdownTokens(source, start)) {
    let pos = Math.max(part.start, previousEnd);
    const stop = part.start + part.length;
    while (i < jinja.length && jinja[i].start < stop) {
      const token = jinja[i++];
      if (pos < token.start)
        yield { start: pos, length: token.start - pos, type: part.type };
      yield token;
      previousEnd = token.start + token.length;
      pos = Math.max(pos, previousEnd);
    }
    if (pos < stop) yield { start: pos, length: stop - pos, type: part.type };
  }
  while (i < jinja.length) yield jinja[i++];
}
