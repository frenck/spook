import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

export type SelectorScope = "blueprint" | "script";

function plainMap(node: unknown): node is YAMLMap {
  return isMap(node) && !node.tag && !node.anchor && !node.has("<<");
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

export function* selectorMaps(
  source: string,
  scope: SelectorScope = "blueprint",
) {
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
  if (
    isScalar(key) &&
    !key.tag &&
    !key.anchor &&
    typeof key.value === "string" &&
    plainMap(value)
  )
    return { selector: key.value, fields: value };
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
    (!/^ +$/.test(text.slice(text.lastIndexOf("\n", start - 1) + 1, start)) ||
      !/^ *(?:#.*)?$/.test(suffix))
  )
    return;
  const source = existingKey
    ? text
    : text.slice(0, start) + "spook_probe: null " + text.slice(end);
  function match(map: YAMLMap, selector?: string) {
    if (!existingKey && map.flow) return;
    let found = false;
    const existing: string[] = [];
    for (const { key } of map.items) {
      if (
        !isScalar(key) ||
        key.tag ||
        key.anchor ||
        typeof key.value !== "string"
      )
        return;
      if (
        key.range?.[0] === start &&
        key.type === "PLAIN" &&
        (!existingKey || key.range[1] === end)
      )
        found = true;
      else existing.push(key.value);
    }
    if (found)
      return { start, end, word, existing, ...(selector && { selector }) };
  }

  for (const map of selectorMaps(source, scope)) {
    const type = match(map);
    if (type) return type;
    const options = directOptions(map);
    if (!options) continue;
    const option = match(options.fields, options.selector);
    if (option) return option;
  }
}

export function selectorValuePosition(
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
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  const prefix = /^( +)([\w-]+) *: +(["']?)([\w.-]*)$/.exec(
    text.slice(line, offset),
  );
  if (!prefix) return;
  const [, indent, option, quote, left] = prefix;
  const suffix = /^([\w.-]*)(["']?)(?: +#.*| *)\r?$/.exec(
    text.slice(offset, newline < 0 ? undefined : newline),
  );
  if (!suffix || suffix[2] !== quote) return;
  const start = offset - left.length;
  const end = offset + suffix[1].length;
  // A probe gives an empty value a real range and excludes block scalar
  // content or a continued plain value extending onto the next line.
  const source = text.slice(0, start) + "x" + text.slice(end);
  for (const map of selectorMaps(source, scope)) {
    const options = directOptions(map);
    if (!options || options.fields.flow) continue;
    const pair = options.fields.items.find(
      ({ key }) =>
        isScalar(key) &&
        !key.tag &&
        !key.anchor &&
        key.range?.[0] === line + indent.length,
    );
    const value = pair?.value;
    if (
      isScalar(value) &&
      !value.tag &&
      !value.anchor &&
      value.range?.[0] === start - quote.length &&
      value.range[1] === start + 1 + quote.length
    )
      return { start, end, quote, selector: options.selector, option };
  }
}
