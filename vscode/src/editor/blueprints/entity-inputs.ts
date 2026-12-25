import { isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { mapping } from "../../protocol/values.ts";
import type { BlueprintInstance } from "../configuration/blueprints/inputs.ts";
import type { InstalledBlueprint } from "./catalog.ts";

type Hit = { id: string; start: number };

// The caller resolves the selector for each input key in this file. Names
// alone cannot distinguish an entity input from a text field.
export function inputEntities(
  text: string,
  selectors: Map<number, unknown>,
): Hit[] {
  if (!selectors.size) return [];
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length) return [];
  const hits: Hit[] = [];

  function record(node: unknown) {
    if (!isScalar(node) || node.tag || node.anchor || !node.range) return;
    const id = node.value;
    if (typeof id !== "string" || !/^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(id))
      return;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    if (text.slice(start, node.range[1] - quote) === id)
      hits.push({ id, start });
  }

  visit(doc, {
    Collection(_, node) {
      if (node.tag || node.anchor || (isMap(node) && node.has("<<")))
        return visit.SKIP;
    },
    Pair(_, { key, value }) {
      if (!isScalar(key) || key.tag || key.anchor || !key.range) return;
      const selector = selectors.get(key.range[0]);
      if (!mapping(selector) || Object.keys(selector).length !== 1) return;
      const [kind, config] = Object.entries(selector)[0];
      if (config !== null && !mapping(config)) return;
      let ids = value;
      if (kind === "target") {
        if (!isMap(value) || value.tag || value.anchor || value.has("<<"))
          return;
        ids = value.items.find(
          ({ key }) =>
            isScalar(key) &&
            !key.tag &&
            !key.anchor &&
            key.value === "entity_id",
        )?.value;
      } else if (kind === "entity") {
        const multiple = config?.multiple;
        if (multiple !== undefined && typeof multiple !== "boolean") return;
        if (isSeq(ids) !== (multiple === true)) return;
      } else return;
      if (isSeq(ids)) {
        if (!ids.tag && !ids.anchor) ids.items.forEach(record);
      } else record(ids);
    },
  });
  return hits;
}

export function managedInputEntities(
  text: string,
  use: BlueprintInstance,
  definition: InstalledBlueprint,
) {
  const selectors = new Map<number, unknown>();
  for (const input of definition.inputs) {
    const key = use.inputs.get(input.id);
    if (key && input.selector) selectors.set(key.start, input.selector);
  }
  return inputEntities(text, selectors);
}
