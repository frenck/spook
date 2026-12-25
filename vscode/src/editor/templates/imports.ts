import { scalarAt } from "./template-position.ts";

export type Token = { value: string; start: number };
type Target = { path: string; macro?: string };
const pairs = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
const closes = /^[)\]}]$/;
export const identifier = /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u;

// Keep string literals intact, including delimiters that look like tags.
// Returns whether it got to the end. Halfway a word, the rest is unknown.
export function* tags(
  source: string,
): Generator<{ statement: boolean; words: Token[] }, boolean> {
  const open = /\{[#%{]/g;
  const token =
    /\s+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[_\p{ID_Start}][_\p{ID_Continue}]*|./suy;
  let match;
  while ((match = open.exec(source))) {
    if (match[0] === "{#") {
      const end = source.indexOf("#}", open.lastIndex);
      if (end < 0) return false;
      open.lastIndex = end + 2;
      continue;
    }
    const statement = match[0] === "{%";
    const close = statement ? "%}" : "}}";
    const words: Token[] = [];
    // The closing brackets that still have to come.
    const brackets: (string | undefined)[] = [];
    let first: { start: number; count: number } | undefined;
    token.lastIndex = open.lastIndex;
    for (;;) {
      const start = token.lastIndex;
      if (source.startsWith(close, start)) {
        if (!brackets.length) break;
        // Two dictionaries can end here, and then the tag goes on.
        first ??= { start, count: words.length };
      }
      const value = token.exec(source)?.[0];
      const isHalf = !value || value === '"' || value === "'";
      const isWrong =
        isHalf || (closes.test(value) && brackets.pop() !== value);
      if (isWrong && first) {
        // It does not go on, so a bracket is missing. The tag ended there.
        token.lastIndex = first.start;
        words.length = first.count;
        break;
      }
      if (isHalf) return false;
      if (pairs.has(value)) brackets.push(pairs.get(value));
      if (!/^\s/.test(value)) words.push({ value, start });
    }
    open.lastIndex = token.lastIndex + 2;
    if (words[0]?.value === "-" || words[0]?.value === "+") words.shift();
    if (statement && words[0]?.value === "raw") {
      const end = /\{%[-+]?\s*endraw\s*[-+]?%\}/g;
      end.lastIndex = open.lastIndex;
      if (!end.test(source)) return false;
      open.lastIndex = end.lastIndex;
      continue;
    }
    yield { statement, words };
  }
  return true;
}

export function readsToTheEnd(source: string) {
  const words = tags(source);
  let step = words.next();
  while (!step.done) step = words.next();
  return step.value;
}

export function templatePath(value: string) {
  if (!/^['"]/.test(value)) return;
  const path = value.slice(1, -1);
  if (
    !path.endsWith(".jinja") ||
    path.length > 512 ||
    /[\\:\x00-\x1f]/.test(path)
  )
    return;
  const parts = path.split("/");
  if (
    parts.length <= 32 &&
    parts.every((part) => part && !part.startsWith("."))
  )
    return path;
}

export function importedTemplate(
  text: string,
  offset: number,
  yaml: boolean,
): Target | undefined {
  if (!text.includes("import")) return;
  const template = yaml ? scalarAt(text, offset) : { source: text, at: offset };
  if (!template) return;
  const { source, at } = template;
  const selected = (word: Token) =>
    word.start <= at && at <= word.start + word.value.length;
  let names = new Map<string, Target>();
  const outside: (typeof names)[] = [];
  for (const { statement, words } of tags(source)) {
    const [tag, file, op] = words;
    if (!tag) continue;
    if (tag.start > at) return;
    // The names of a loop are gone after it.
    if (statement && tag.value === "for") outside.push(new Map(names));
    if (statement && tag.value === "endfor") names = outside.pop() ?? names;
    if (statement && (tag.value === "from" || tag.value === "import")) {
      const path = file && templatePath(file.value);
      const namespace = tag.value === "import";
      if (!path || op?.value !== (namespace ? "as" : "import")) continue;
      if (selected(file)) return { path };
      for (let i = 3; words[i] && identifier.test(words[i].value); i++) {
        const name = words[i];
        if (words[i + 1]?.value === "as") i += 2;
        const alias = words[i];
        if (!alias || !identifier.test(alias.value)) break;
        const target = namespace ? { path } : { path, macro: name.value };
        if (selected(name) || selected(alias)) return target;
        names.set(alias.value, target);
        if (namespace || words[i + 1]?.value !== ",") break;
        i++;
      }
      continue;
    }
    if (statement && ["set", "for", "macro"].includes(tag.value) && file)
      names.delete(file.value);
    const i = words.findIndex(
      (word) => identifier.test(word.value) && selected(word),
    );
    if (i < 0) continue;
    const value = words[i].value;
    if (words[i - 1]?.value === ".") {
      const owner = names.get(words[i - 2]?.value);
      if (
        owner &&
        !owner.macro &&
        words[i - 3]?.value !== "." &&
        identifier.test(value)
      )
        return { path: owner.path, macro: value };
      return;
    }
    if (words[i - 1]?.value !== "|" && words[i - 1]?.value !== "is")
      return names.get(value);
  }
}

// Of two macros with one name the last one counts.
export function macroOffset(text: string, name: string) {
  let found: number | undefined;
  for (const { statement, words } of tags(text)) {
    if (
      statement &&
      words[0]?.value === "macro" &&
      words[1]?.value === name &&
      words[2]?.value === "("
    )
      found = words[1].start;
  }
  return found;
}
