import { isMap, parseDocument, visit } from "yaml";

import { placeholders } from "../configuration/tags.ts";
import { scopedTriggers } from "../templates/members/trigger.ts";
import { triggerLiterals } from "../templates/template-position.ts";
import { triggerAt, type triggerScope } from "./trigger-groups.ts";
import { mappedTriggerIds, type TriggerId } from "./trigger-ids.ts";

type Scope = ReturnType<typeof triggerScope>;

// Only navigation needs these extra references. A Jinja comparison cannot
// be edited as a YAML condition or safely rewritten by the rename provider.
const cache = new WeakMap<Scope, TriggerId[]>();

function comparisons(scope: Scope): TriggerId[] {
  const cached = cache.get(scope);
  if (cached) return cached;
  const found: TriggerId[] = [];
  cache.set(scope, found);
  const { text, start } = scope;
  if (!/trigger\s*\.\s*id\b/.test(text)) return found;
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: "kind" in scope ? placeholders : undefined,
  });
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length || !isMap(root)) return found;
  const ids = mappedTriggerIds(root);
  if (!ids) return found;
  visit(root, {
    Scalar(key, node) {
      if (key === "key" || node.tag) return;
      const literals = triggerLiterals(text, node);
      if (!literals.length) return;
      const visible = new Set(
        scopedTriggers(root, literals[0].start, ids)
          .filter((entry) => entry.role === "definition")
          .map((entry) => entry.id),
      );
      for (const literal of literals) {
        if (visible.has(literal.id))
          found.push({
            id: literal.id,
            role: "reference",
            start: start + literal.start,
            end: start + literal.end,
          });
      }
    },
  });
  return found;
}

export function triggerLocations(
  scopes: Scope[],
  offset: number,
  mode: "definition" | "references" | "all",
) {
  const scope = scopes.find(
    (s) => s.start <= offset && offset <= s.start + s.text.length,
  );
  if (!scope?.entries.length) return;
  const entry =
    triggerAt([scope], offset)?.entry ??
    comparisons(scope).find(
      (item) => item.start <= offset && offset <= item.end,
    );
  if (!entry) return;
  const group = scope.groups.get(entry.id);
  if (!group) return;
  if (mode === "definition")
    return entry.role === "reference" ? group.definitions : undefined;
  return [
    ...(mode === "all" ? group.definitions : []),
    ...group.references,
    ...comparisons(scope).filter((item) => item.id === entry.id),
  ];
}
