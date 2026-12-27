import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { lineStart } from "../lines.ts";
import { parseYaml } from "../parse.ts";

export type ClipboardYaml = {
  // Without the indentation it had where it came from.
  text: string;
  root: YAMLMap | YAMLMap[];
};

const limit = 65_536;

// YAML from a forum or a documentation page. Selecting it by hand often leaves
// out the indentation of the first line, so its other lines are too deep.
export function copiedYaml(clipboard: string): ClipboardYaml | undefined {
  if (clipboard.length > limit) return;
  const lines = clipboard
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*```.*\n/, "")
    .replace(/\n```\s*$/, "")
    // Web pages indent with spaces that YAML does not know.
    .replace(/^[ \u00a0]+/gm, (space) => " ".repeat(space.length))
    .trimEnd()
    .split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  if (!lines.length || lines.some((line) => /^ *\t/.test(line))) return;

  const depths = lines
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => line.search(/\S/));
  const first = lines[0].search(/\S/);
  const rest = depths.length ? Math.min(...depths) : first;
  const attempts = [[Math.min(first, rest), Math.min(first, rest)]];
  if (first < rest) attempts.push([first, rest], [first, rest - 2]);

  for (const [head, body] of attempts) {
    if (body < 0) continue;
    const text = [
      lines[0].slice(head),
      ...lines.slice(1).map((line) => line.slice(body)),
    ].join("\n");
    const root = rows(text);
    if (root) return { text, root };
  }
}

function rows(text: string) {
  const { contents, errors } = parseYaml(text);
  if (errors.length) return;
  if (isMap(contents) && !contents.flow) return contents;
  if (isSeq(contents) && !contents.flow && contents.items.length) {
    const { items } = contents;
    if (items.every((item) => isMap(item))) return items;
  }
}

// The lines of a value on its own, like the steps below "actions:".
export function inner(text: string, value: { range?: unknown }) {
  const [from, to] = value.range as [number, number];
  const start = lineStart(text, from);
  const lines = text.slice(start, to).trimEnd().split("\n");
  const indent = lines[0].search(/\S/);
  return lines.map((line) => line.slice(indent)).join("\n");
}

// The text without one of the keys of its mapping.
export function withoutKey(text: string, map: YAMLMap, name: string) {
  const index = map.items.findIndex(
    ({ key }) => isScalar(key) && key.value === name,
  );
  if (index < 0) return text;
  const at = (item: number) => {
    const key = map.items[item]?.key;
    return isScalar(key) && key.range ? key.range[0] : text.length;
  };
  return text.slice(0, at(index)) + text.slice(at(index + 1));
}
