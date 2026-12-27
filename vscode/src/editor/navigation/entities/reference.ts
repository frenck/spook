import { isPair, isScalar, isSeq, visit } from "yaml";

import { placeholders } from "../../configuration/tags.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { entityUnderCursor } from "../../explore/entity-at.ts";
import { validTargetId } from "../../targets/target-references.ts";
import { parseYaml } from "../../yaml/parse.ts";
import { textRange } from "../../yaml/text-range.ts";

export function entityReferenceAt(
  text: string,
  offset: number,
  kind?: DocumentKind,
): string | undefined {
  // Managed documents know which slots are entity targets. Keep that stricter
  // check for action payloads and custom dashboard cards.
  if (kind) return entityUnderCursor(text, offset, kind);
  if (/\{[{%]/.test(text)) {
    const id = entityUnderCursor(text, offset);
    if (id) return id;
  }
  if (!text.includes("entity")) return;
  const doc = parseYaml(text, { customTags: placeholders });
  if (doc.errors.length || doc.warnings.length) return;
  let result: string | undefined;
  visit(doc, {
    Collection(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
    },
    Scalar(key, node, parents) {
      if (
        key === "key" ||
        node.tag ||
        node.anchor ||
        !node.range ||
        typeof node.value !== "string"
      )
        return;
      const [start, end] = node.range;
      if (offset < start || offset > end) return;
      const list = isSeq(parents.at(-1));
      const pair = parents.at(list ? -2 : -1);
      if (!isPair(pair) || !isScalar(pair.key) || pair.key.tag) return;
      const field = pair.key.value;
      if (field !== "entity_id" && field !== "entity") return;
      const range = textRange(text, node);
      if (!range) return;
      const ids =
        !list && field === "entity_id" ? node.value.split(",") : [node.value];
      if (!ids.every((id) => validTargetId("entity", id.trim()))) return;
      let left = range.start;
      for (const part of ids) {
        const id = part.trim();
        const from = left + part.indexOf(id);
        if (from <= offset && offset <= from + id.length) {
          result = id;
          return visit.BREAK;
        }
        left += part.length + 1;
      }
    },
  });
  return result;
}
