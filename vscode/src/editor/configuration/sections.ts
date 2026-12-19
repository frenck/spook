import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { rows } from "../completion/action-position.ts";

type Kind = "automation" | "script";
export type Section = { kind: Kind; start: number; end: number; text: string };

// A script include can hold one script or a dictionary keyed by script ID.
function* scripts(value: unknown): Generator<YAMLMap> {
  if (!isMap(value)) return;
  const sequence = value.get("sequence", true);
  const instance = value.get("use_blueprint", true);
  const blueprint = value.get("blueprint", true);
  if (
    (sequence && !(isMap(sequence) && sequence.has("sequence"))) ||
    (isMap(instance) && instance.has("path")) ||
    (isMap(blueprint) && blueprint.get("domain") === "script") ||
    isScalar(value.get("alias", true))
  ) {
    yield value;
    return;
  }
  for (const pair of value.items) if (isMap(pair.value)) yield pair.value;
}

// Keep the original columns, including the indentation of a list item.
// A position in the projected document maps back by adding start.
export function sections(text: string, domain: string | undefined): Section[] {
  if (domain && domain !== "automation" && domain !== "script") return [];
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  // A field name being typed is still an unambiguous mapping key.
  if (
    doc.errors.some(
      (error) =>
        error.code !== "MISSING_CHAR" ||
        !/^[a-zA-Z0-9_]+$/.test(text.slice(...error.pos)),
    )
  )
    return [];
  const result: Section[] = [];
  function collect(kind: Kind, value: unknown) {
    for (const map of kind === "automation" ? rows(value) : scripts(value)) {
      if (!map.range || map.flow || map.tag || map.anchor) continue;
      const [first, last] = map.range;
      const start = first ? text.lastIndexOf("\n", first - 1) + 1 : 0;
      if (!/^ *(?:- +)?$/.test(text.slice(start, first))) continue;

      // YAML leaves trailing spaces and empty lines outside the node range.
      // Keep them for completion, stopping before a sibling's indentation.
      const blank = /[ \t\r\n]*/y;
      blank.lastIndex = last;
      blank.exec(text);
      let end = blank.lastIndex;
      if (end < text.length) end = text.lastIndexOf("\n", end - 1);
      if (end <= first) continue;
      if (text[end - 1] === "\r") end--;
      result.push({
        kind,
        start,
        end,
        text: " ".repeat(first - start) + text.slice(first, end),
      });
    }
  }
  function packageSections(root: unknown) {
    if (!isMap(root)) return;
    for (const pair of root.items) {
      if (!isScalar(pair.key)) continue;
      const kind = String(pair.key.value).split(" ")[0];
      if (kind === "automation" || kind === "script") collect(kind, pair.value);
    }
  }
  if (domain === "automation" || domain === "script")
    collect(domain, doc.contents);
  else if (isMap(doc.contents)) {
    packageSections(doc.contents);
    const home = doc.contents.get("homeassistant", true);
    const packages = isMap(home) && home.get("packages", true);
    if (isMap(packages))
      for (const pair of packages.items) packageSections(pair.value);
  }
  return result;
}
