import { everyTag, identifier } from "../../templates/tags.ts";

// The words of a template, as far as Spook needs them to put a variable where
// an ID was written.

export type Word = {
  kind: "string" | "name" | "number" | "sign";
  start: number;
  end: number;
  text: string;
};

export function isTemplate(value: unknown): value is string {
  return typeof value === "string" && /\{[{%#]/.test(value);
}

// Every word in the expressions of a template. Its plain text, its comments and
// what is in a raw block are not in here. Nothing at all when the template does
// not end the way it should.
export function wordsOf(source: string): Word[] | undefined {
  const words: Word[] = [];
  for (const { words: inTag, finished } of everyTag(source)) {
    if (!finished) return;
    if (/^(?:end)?raw$/.test(inTag[0]?.value)) continue;
    for (const { value, start } of inTag)
      words.push({
        kind: kindOf(value),
        start,
        end: start + value.length,
        text: value,
      });
  }
  return words;
}

function kindOf(text: string): Word["kind"] {
  if (/^['"]/.test(text)) return "string";
  if (identifier.test(text)) return "name";
  return /^\d/.test(text) ? "number" : "sign";
}

export type Literal = {
  value: string;
  start: number;
  end: number;
  // The function or filter that gets it as what it is about.
  given?: string;
};

// Every text in quotes that stands on its own. Two next to each other are one
// text for Jinja, so neither of those is.
export function literalsOf(words: Word[]): Literal[] {
  return words.flatMap((own, index) => {
    if (own.kind !== "string") return [];
    const before = words[index - 1];
    const after = words[index + 1];
    if (before?.kind === "string" || after?.kind === "string") return [];

    const given =
      before?.text === "(" && words[index - 2]?.kind === "name"
        ? words[index - 2].text
        : after?.text === "|"
          ? words[index + 2]?.text
          : undefined;
    const { start, end, text } = own;
    return [{ value: text.slice(1, -1), start, end, given }];
  });
}

// The template with every variable it can reach written out as its value. Two
// templates that come out the same do the same. A text that is one of these
// values gets the same quotes, whoever wrote it.
export function writtenOut(
  source: string,
  reachable: ReadonlyMap<string, string>,
  added: ReadonlyMap<string, string>,
) {
  if (!isTemplate(source)) return source;
  const words = wordsOf(source);
  if (!words) return source;

  const values = new Set(added.values());
  let result = "";
  let done = 0;
  for (const [index, { kind, start, end, text }] of words.entries()) {
    const value =
      kind === "string" && values.has(text.slice(1, -1))
        ? text.slice(1, -1)
        : kind === "name" && isVariable(words, index)
          ? reachable.get(text)
          : undefined;
    if (value === undefined) continue;
    result += source.slice(done, start) + JSON.stringify(value);
    done = end;
  }
  return result + source.slice(done);
}

// Not the name of an attribute, a filter, a test or an argument.
function isVariable(words: Word[], index: number) {
  const before = words[index - 1]?.text;
  const after = words[index + 1]?.text;
  if (before === "." || before === "|" || before === "is") return false;
  // A single = is of an argument, and two compare.
  return after !== "=" || words[index + 2]?.text === "=";
}

// An entity written as states.light.hall.
export function dottedOf(words: Word[]) {
  return words.flatMap(({ text, start }, index) => {
    if (text !== "states" || words[index - 1]?.text === ".") return [];
    const [dot, domain, between, id] = words.slice(index + 1, index + 5);
    if (dot?.text !== "." || between?.text !== ".") return [];
    if (domain.kind !== "name" || id?.kind !== "name") return [];
    return [{ id: domain.text + "." + id.text, start, end: id.end }];
  });
}
