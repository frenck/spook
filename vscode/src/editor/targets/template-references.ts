import { isMap, isPair, isScalar, isSeq, visit } from "yaml";

import { cachedSections, sectionYaml } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { scanCalls } from "../templates/calls/scan.ts";
import { scalarOffsets } from "../templates/decoded.ts";
import { variablesIn } from "../variables/variable-scope.ts";
import { parseYaml, type YamlDocument } from "../yaml/parse.ts";
import { createdEntities, type TargetReference } from "./target-references.ts";

// Only functions whose first argument is an entity ID. Other helpers may
// accept the same string as a device name, area name or label.
const helpers = new Set([
  "states",
  "state_attr",
  "is_state",
  "is_state_attr",
  "has_value",
  "is_hidden_entity",
  "entity_name",
  "config_entry_id",
]);

// Home Assistant never renders the note of a step, trigger or condition. A note
// in the data of an action is a value like any other.
function isNote(path: readonly unknown[]) {
  const keys = path.flatMap((node) =>
    isPair(node) && isScalar(node.key) ? [String(node.key.value)] : [],
  );
  return (
    keys.at(-1) === "note" &&
    !keys.some((key) => /(?:^|_)data(?:_template)?$|variables$/.test(key))
  );
}

// The name, the description and the note are words for people. Home Assistant
// never renders those either.
export function isProse(path: readonly unknown[]) {
  const parent = path.at(-1);
  return (
    isPair(parent) &&
    isScalar(parent.key) &&
    (["alias", "description"].includes(String(parent.key.value)) ||
      isNote(path))
  );
}

export function templateEntityReferences(
  text: string,
  domain?: "automation" | "script",
  // The tree of the text, when there is one already.
  tree: () => YamlDocument = () =>
    parseYaml(text, { customTags: placeholders }),
): TargetReference[] {
  if (!/\{[{%]/.test(text) || !text.includes("(")) return [];
  const doc = tree();
  if (doc.errors.length || doc.warnings.length) return [];
  const root = isSeq(doc.contents) ? doc.contents.items[0] : doc.contents;
  const created =
    domain && isMap(root) ? createdEntities(text, root, domain) : undefined;
  const result: TargetReference[] = [];
  visit(doc, {
    Collection(key, node) {
      if (
        key === "key" ||
        node.tag ||
        node.anchor ||
        (isMap(node) && node.has("<<"))
      )
        return visit.SKIP;
    },
    Scalar(key, node, path) {
      const value = node.value;
      if (
        key === "key" ||
        node.tag ||
        node.anchor ||
        typeof value !== "string" ||
        !/\{[{%]/.test(value)
      )
        return;
      const calls = scanCalls(value);
      if (!calls.length) return;
      const offsets = scalarOffsets(text, node, value);
      if (!offsets) return;
      if (domain && isProse(path)) return;
      const scope =
        domain && isMap(root)
          ? variablesIn(root, offsets[calls[0].start], domain)
          : [];
      if (domain && !scope.length) return;
      for (const { kind, name, args } of calls) {
        if (scope.some((variable) => variable.name === name)) continue;
        if (kind !== "function" || (!helpers.has(name) && name !== "expand"))
          continue;
        for (const arg of name === "expand" ? args : args.slice(0, 1)) {
          if (arg.name) continue;
          const match = /^(['"])([a-z0-9_]+\.[a-z0-9_]+)\1$/.exec(
            value.slice(arg.start, arg.end),
          );
          if (!match) continue;
          const id = match[2];
          const start = offsets[arg.start + 1];
          const end = offsets[arg.end - 2] + 1;
          if (text.slice(start, end) === id)
            result.push({
              kind: "entity",
              id,
              start,
              end,
              ...(created?.has(id) && { created: true }),
            });
        }
      }
    },
  });
  return result.sort((a, b) => a.start - b.start);
}

export const configurationTemplates = cachedSections((section) =>
  templateEntityReferences(section.text, section.kind, () =>
    sectionYaml(section),
  ),
);
