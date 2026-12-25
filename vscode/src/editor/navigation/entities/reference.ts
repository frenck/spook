import { isPair, isScalar, isSeq, parseDocument, visit } from "yaml";

import { placeholders } from "../../configuration/tags.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { entityUnderCursor } from "../../explore/entity-at.ts";
import { validTargetId } from "../../targets/target-references.ts";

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
  const doc = parseDocument(text, {
    stringKeys: true,
    customTags: placeholders,
    logLevel: "error",
  });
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
      // Only accept exact source text so escapes cannot shift the hit range.
      const quote =
        node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
      const raw = text.slice(start + quote, end - quote);
      if (raw !== node.value) return;
      const ids = !list && field === "entity_id" ? raw.split(",") : [raw];
      if (!ids.every((id) => validTargetId("entity", id.trim()))) return;
      let left = start + quote;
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
