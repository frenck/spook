import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  type Scalar,
  type YAMLMap,
} from "yaml";

import { nestedOption, selectorType, type Shape } from "./selector-nested.ts";

export type SelectorScope = "blueprint" | "script";

function plainMap(node: unknown): node is YAMLMap {
  return isMap(node) && !node.tag && !node.anchor && !node.has("<<");
}

function plainKey(node: unknown): node is Scalar<string> {
  return (
    isScalar(node) &&
    !node.tag &&
    !node.anchor &&
    typeof node.value === "string"
  );
}

// A section can group inputs one level deep. Never follow a selector-shaped
// object inside an input's default, an action or another arbitrary mapping.
function* selectors(node: unknown, allowSections: boolean): Generator<YAMLMap> {
  if (!plainMap(node)) return;
  for (const { key, value } of node.items) {
    if (!isScalar(key) || key.tag || key.anchor || !plainMap(value)) continue;
    if (value.has("input")) {
      if (allowSections) yield* selectors(value.get("input", true), false);
      continue;
    }
    const selector = value.get("selector", true);
    if (plainMap(selector)) yield selector;
  }
}

function* selectorMaps(source: string, scope: SelectorScope) {
  const doc = parseDocument(source, {
    schema: "failsafe",
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
  });
  if (doc.errors.length || !plainMap(doc.contents)) return;
  if (scope === "script") {
    yield* selectors(doc.contents.get("fields", true), false);
    return;
  }
  const meta = doc.contents.get("blueprint", true);
  if (!plainMap(meta)) return;

  yield* selectors(meta.get("input", true), true);
}

function directOptions(map: YAMLMap) {
  if (map.items.length !== 1) return;
  const { key, value } = map.items[0];
  if (plainKey(key) && plainMap(value))
    return { selector: key.value, fields: value, key };
}

// One mapping of a selector: the one that names its type, or one that holds
// options. What it can hold follows from the selector or nested schema.
export type SelectorLevel = {
  map: YAMLMap;
  selector?: string;
  // Below the direct options of the selector itself.
  nested?: true;
  // Inside a choose selector, which cannot hold another one.
  choice?: true;
  // What to call this mapping, and where to point when something is missing.
  name?: string;
  owner?: Scalar;
};

function* typeLevels(
  map: YAMLMap,
  place: Pick<SelectorLevel, "nested" | "choice"> = {},
): Generator<SelectorLevel> {
  yield { map, ...place };
  const options = directOptions(map);
  if (options)
    yield* optionLevels({
      map: options.fields,
      selector: options.selector,
      name: options.selector,
      owner: options.key,
      ...(place.nested && { nested: true }),
    });
}

function* optionLevels(
  level: SelectorLevel & { selector: string },
): Generator<SelectorLevel> {
  yield level;
  for (const { key, value } of level.map.items) {
    if (!plainKey(key)) continue;
    const child = nestedOption(level.selector, key.value);
    if (!child) continue;
    if (child.schema === selectorType) {
      if (plainMap(value))
        yield* typeLevels(value, {
          nested: true,
          ...(level.selector === "choice" && { choice: true }),
        });
      continue;
    }

    for (const [map, owner, name] of nestedMaps(key, value, child.shape))
      yield* optionLevels({
        map,
        selector: child.schema,
        nested: true,
        name,
        owner,
      });
  }
}

function* nestedMaps(
  key: Scalar<string>,
  value: unknown,
  shape: Shape,
): Generator<[YAMLMap, Scalar, string]> {
  if (shape === "names") {
    if (!plainMap(value)) return;
    for (const item of value.items)
      if (plainKey(item.key) && plainMap(item.value))
        yield [item.value, item.key, item.key.value];
    return;
  }

  if (shape !== "list" && plainMap(value)) yield [value, key, key.value];
  if (shape === "map" || !isSeq(value) || value.tag || value.anchor) return;
  // A select takes plain texts or mappings, never both.
  if (value.items.some((row) => isScalar(row) && row.value)) return;
  for (const row of value.items) {
    if (!plainMap(row)) continue;
    const first = row.items[0]?.key;
    yield [row, isScalar(first) ? first : key, key.value];
  }
}

export function* selectorLevels(
  source: string,
  scope: SelectorScope = "blueprint",
) {
  for (const map of selectorMaps(source, scope)) yield* typeLevels(map);
}

export function selectorPosition(
  text: string,
  offset: number,
  scope: SelectorScope = "blueprint",
) {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > text.length ||
    !text.includes("selector")
  )
    return;
  let start = offset,
    end = offset;
  while (start > 0 && /[\w-]/.test(text[start - 1])) start--;
  while (end < text.length && /[\w-]/.test(text[end])) end++;
  const word = text.slice(start, end);
  const newline = text.indexOf("\n", end);
  const suffix = text
    .slice(end, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  const existingKey = !!word && /^ *:/.test(suffix);
  // Complete a blank or unfinished block key before asking YAML where it belongs.
  if (
    !existingKey &&
    (!/^ +(?:- +)*$/.test(
      text.slice(text.lastIndexOf("\n", start - 1) + 1, start),
    ) ||
      !/^ *(?:#.*)?$/.test(suffix))
  )
    return;
  const source = existingKey
    ? text
    : text.slice(0, start) + "spook_probe: null " + text.slice(end);
  for (const { map, selector, nested, choice } of selectorLevels(
    source,
    scope,
  )) {
    if (!existingKey && map.flow) continue;
    const keys = map.items.map(({ key }) => key);
    if (!keys.every(plainKey)) continue;
    const found = keys.find(
      (key) =>
        key.range?.[0] === start &&
        key.type === "PLAIN" &&
        (!existingKey || key.range[1] === end),
    );
    if (!found) continue;
    return {
      start,
      end,
      word,
      existing: keys.filter((key) => key !== found).map((key) => key.value),
      ...(selector && { selector }),
      ...(nested && { nested }),
      ...(choice && { choice }),
    };
  }
}

type SelectorValuePosition = {
  start: number;
  end: number;
  quote: string;
  selector: string;
  option: string;
  domains?: string[];
  // The other values, when this one is part of a list.
  listed?: string[];
};

export function selectorValuePosition(
  text: string,
  offset: number,
  scope: SelectorScope = "blueprint",
): SelectorValuePosition | undefined {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > text.length ||
    !text.includes("selector")
  )
    return;
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  // The value follows its key, or is one of a list below that key.
  const prefix = /^( +(?:- +)*)(?:([\w-]+) *: +)?(["']?)([\w.-]*)$/.exec(
    text.slice(line, offset),
  );
  if (!prefix) return;
  const [, indent, option, quote, left] = prefix;
  if (!option && !indent.includes("-")) return;
  const suffix = /^([\w.-]*)(["']?)(?: +#.*| *)\r?$/.exec(
    text.slice(offset, newline < 0 ? undefined : newline),
  );
  if (!suffix || suffix[2] !== quote) return;
  const start = offset - left.length;
  const end = offset + suffix[1].length;
  // A probe gives an empty value a real range and excludes block scalar
  // content or a continued plain value extending onto the next line.
  const source = text.slice(0, start) + "x" + text.slice(end);
  const probed = (node: unknown) =>
    isScalar(node) &&
    !node.tag &&
    !node.anchor &&
    node.range?.[0] === start - quote.length &&
    node.range[1] === start + 1 + quote.length;

  for (const { map, selector } of selectorLevels(source, scope)) {
    if (!selector || map.flow) continue;
    const position = { start, end, quote, selector };
    for (const { key, value } of map.items) {
      if (!plainKey(key)) continue;
      // The domains next to a device class decide which ones exist.
      const domains =
        key.value === "device_class" ? texts(map.get("domain", true)) : [];
      const field = {
        ...position,
        option: key.value,
        ...(domains.length && { domains }),
      };
      if (option) {
        if (key.range?.[0] === line + indent.length && probed(value))
          return field;
        continue;
      }

      if (!isSeq(value) || value.flow || value.tag || value.anchor) continue;
      if (value.items.some(probed))
        return {
          ...field,
          listed: value.items.filter((item) => !probed(item)).flatMap(texts),
        };
    }
  }
}

function texts(node: unknown): string[] {
  if (isSeq(node)) return node.items.flatMap(texts);
  return isScalar(node) && typeof node.value === "string" && node.value
    ? [node.value]
    : [];
}
