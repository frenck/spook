import { isScalar, parseDocument, type YAMLMap } from "yaml";

import { plainMap } from "../../yaml/plain.ts";

// Where an entity gets its ID in the registry of Home Assistant.
export type Definition = {
  domain: string;
  uniqueId: string;
  start: number;
  end: number;
};

// A row in which every key is what it looks like.
export function plainRow(row: YAMLMap) {
  return (
    plainMap(row) &&
    row.items.every(({ key }) => isScalar(key) && !key.tag && !key.anchor)
  );
}

export function literalId(
  node: unknown,
  text: string,
  domain: "scene" | "automation" | "template",
) {
  if (
    !isScalar(node) ||
    !node.range ||
    node.tag ||
    node.anchor ||
    node.type === "BLOCK_LITERAL" ||
    node.type === "BLOCK_FOLDED"
  )
    return;
  const [start, end] = node.range;
  const raw = text.slice(start, end);
  if (/[\r\n]/.test(raw)) return;
  // Only scenes coerce integer IDs to text. Read the digits directly so
  // large IDs never pass through a JavaScript number.
  if (domain === "scene" && /^(?:0|-?[1-9][0-9]*)$/.test(raw))
    return { uniqueId: raw, start, end };
  if (
    typeof node.value !== "string" ||
    !node.value.trim() ||
    /[\p{Cc}\p{Cf}]|\{[{%#]|\[\[\[/u.test(node.value)
  )
    return;
  if (node.type === "PLAIN") {
    if (/^(?:yes|no|on|off)$/i.test(raw)) return;
    if (/^[+.-]?\d/.test(raw)) {
      // YAML 1.1 also recognizes dates and sexagesimal numbers.
      const legacy = parseDocument(raw, { version: "1.1" });
      if (
        legacy.errors.length ||
        !isScalar(legacy.contents) ||
        legacy.contents.value !== node.value
      )
        return;
    }
  }
  return { uniqueId: node.value, start, end };
}
