import { bindsNothing, everyTag, identifier } from "./tags.ts";

type Reference = { name: string; start: number; end: number };

const reserved = new Set([
  "true",
  "True",
  "false",
  "False",
  "none",
  "None",
  "and",
  "or",
  "not",
  "is",
  "in",
  "if",
  "else",
]);

// Keep offsets in the original YAML. A space before a decoded quote does
// not change the boundaries of identifiers outside Jinja strings.
function scalar(source: string) {
  if (source.startsWith("'")) return source.replaceAll("''", " '");
  if (source.startsWith('"')) {
    if (/\\[^"]/.test(source)) return;
    return source.replaceAll('\\"', ' "');
  }
  if (/^[>|]/.test(source)) {
    const header = source.indexOf("\n");
    if (header < 0) return;
    return " ".repeat(header) + source.slice(header);
  }
  return source;
}

export function templateNames(source: string): Reference[] {
  return scanTemplateNames(source) ?? [];
}

// Every name a template may read. When what it reads is uncertain, like when
// it sets names of its own, that is every word in its expressions.
export function possibleNames(source: string, value: string): Set<string> {
  const certain = scanTemplateNames(source, true);
  if (certain) return new Set(certain.map(({ name }) => name));

  const names = new Set<string>();
  const quoted = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g;
  const expression =
    /\{[{%]((?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|(?![%}]\})[^])*)/g;
  for (const [, inside] of value.matchAll(expression))
    for (const [word] of inside
      .replace(quoted, "''")
      .matchAll(/(?<![.\p{ID_Continue}])[_\p{ID_Start}][_\p{ID_Continue}]*/gu))
      names.add(word);
  return names;
}

// Rename needs to distinguish an uncertain parse from an empty expression.
export function scanTemplateNames(
  source: string,
  includeCalls = false,
): Reference[] | undefined {
  const text = scalar(source);
  if (!text) return;
  const result: Reference[] = [];
  for (const { kind, words: all, finished } of everyTag(text)) {
    if (!finished) return;
    // A binding anywhere in this scalar can shadow a YAML variable.
    if (kind === "statement" && !bindsNothing.has(all[0]?.value)) return;

    const words = kind === "statement" ? all.slice(1) : all;
    let braces = 0;
    for (const [index, { value, start }] of words.entries()) {
      if (value === "{") braces++;
      if (value === "}" && !braces--) return;
      if (!identifier.test(value) || reserved.has(value)) continue;

      const earlier = words[index - 2]?.value;
      const before = words[index - 1]?.value;
      const next = words[index + 1]?.value;
      const isMember = before === ".";
      const isFilter = before === "|";
      const isTest = before === "is" || (earlier === "is" && before === "not");
      const isArgument = next === "=" && words[index + 2]?.value !== "=";
      if (isMember || isFilter || isTest || isArgument) continue;
      if (includeCalls || next !== "(")
        result.push({ name: value, start, end: start + value.length });
    }
    if (braces) return;
  }
  return result;
}
