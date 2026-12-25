import { bracketed, macroDefinitions } from "./macros/definitions.ts";
import { identifier, tags, type Word } from "./tags.ts";
import { scalarAt } from "./template-position.ts";

// A macro of a file, or without one the whole file.
type Target = { path: string; macro?: string };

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

// The file that {% from 'lib.jinja' import temp as t %} or
// {% import 'lib.jinja' as lib %} takes, and the names it is known by here.
// Nothing when the name of the file comes from somewhere else.
export function importIn(words: Word[]) {
  const [tag, file, operation] = words;
  const path = file && templatePath(file.value);
  const isWhole = tag.value === "import";
  if (!path || operation?.value !== (isWhole ? "as" : "import")) return;

  const names: { name: Word; alias: Word; target: Target }[] = [];
  for (let i = 3; words[i] && identifier.test(words[i].value); i++) {
    const name = words[i];
    if (!isWhole && words[i + 1]?.value === "as") i += 2;
    const alias = words[i];
    if (!alias || !identifier.test(alias.value)) break;

    const target = isWhole ? { path } : { path, macro: name.value };
    names.push({ name, alias, target });
    if (isWhole || words[i + 1]?.value !== ",") break;
    i++;
  }
  return { path, file, names };
}

// The names that a loop or a set gives a meaning of its own.
function boundNames([statement, ...words]: Word[]) {
  const ends = statement.value === "for" ? ["in"] : ["=", "|"];
  const end = words.findIndex(({ value }) => ends.includes(value));
  return words
    .slice(0, end < 0 ? words.length : end)
    .filter(({ value }) => identifier.test(value));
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
  const selected = (word: Word) =>
    word.start <= at && at <= word.start + word.value.length;
  let names = new Map<string, Target>();
  const outside: (typeof names)[] = [];
  for (const { kind, words } of tags(source)) {
    const [tag, name] = words;
    if (!tag) continue;
    if (tag.start > at) return;

    const statement = kind === "statement" && tag.value;
    if (statement === "from" || statement === "import") {
      const found = importIn(words);
      if (!found) continue;
      if (selected(found.file)) return { path: found.path };
      for (const { name, alias, target } of found.names) {
        if (selected(name) || selected(alias)) return target;
        names.set(alias.value, target);
      }
      continue;
    }

    // The names of a loop, and those between the brackets of a macro, are gone
    // after it.
    if (statement === "macro" && name) names.delete(name.value);
    if (statement === "for" || statement === "macro")
      outside.push(new Map(names));
    if (statement === "endfor" || statement === "endmacro")
      names = outside.pop() ?? names;

    if (statement === "for" || statement === "set")
      for (const { value } of boundNames(words)) names.delete(value);
    if (statement === "macro")
      for (const [parameter] of bracketed(words, 2)?.parts ?? [])
        names.delete(parameter.value);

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

export function macroOffset(text: string, name: string) {
  return macroDefinitions(text).find((macro) => macro.name === name)?.start;
}
