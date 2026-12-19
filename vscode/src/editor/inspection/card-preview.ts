import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";

import { passiveCard } from "../../../../frontend/shared/src/passive-card.ts";

// Only direct children of a view, section or view header are preview roots.
// A cursor inside a nested card keeps the surrounding layout intact.
function* cards(parent: YAMLMap) {
  const list = parent.get("cards", true);
  if (!isSeq(list)) return;
  for (const [index, card] of list.items.entries()) {
    if (!isMap(card)) continue;
    const token = list.srcToken;
    const dash =
      token?.type === "block-seq"
        ? token.items[index]?.start.find((part) => part.type === "seq-item-ind")
        : undefined;
    yield { card, start: dash?.offset };
  }
}

function* roots(root: YAMLMap) {
  const views = root.get("views", true);
  if (!isSeq(views)) return;
  for (const view of views.items) {
    if (!isMap(view) || view.has("strategy")) continue;
    yield* cards(view);
    const header = view.get("header", true);
    if (isMap(header)) {
      for (const { key, value } of header.items)
        if (isScalar(key) && key.value === "card" && isMap(value))
          yield { card: value, start: key.range?.[0] };
    }
    const sections = view.get("sections", true);
    if (isSeq(sections))
      for (const section of sections.items)
        if (isMap(section) && !section.has("strategy")) yield* cards(section);
  }
}

export function previewCard(
  text: string,
  offset: number,
): Record<string, unknown> | null {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length)
    return null;
  try {
    const doc = parseDocument(text, {
      stringKeys: true,
      prettyErrors: false,
      keepSourceTokens: true,
    });
    const root = doc.contents;
    if (
      doc.errors.length ||
      doc.warnings.length ||
      !isMap(root) ||
      root.has("strategy")
    )
      return null;
    let unsupported = false;
    visit(doc, {
      Alias() {
        unsupported = true;
        return visit.BREAK;
      },
      Node(_, node) {
        if (node.tag) {
          unsupported = true;
          return visit.BREAK;
        }
      },
    });
    if (unsupported) return null;
    let first = text.lastIndexOf("\n", offset - 1) + 1;
    while (text[first] === " " || text[first] === "\t") first++;
    for (const { card, start } of roots(root)) {
      if (!card.range || Math.max(offset, first) < (start ?? card.range[0]))
        continue;
      let end = card.range[1];
      while (end > card.range[0] && /\s/.test(text[end - 1])) end--;
      if (offset > end) continue;
      const config = card.toJS(doc, { maxAliasCount: 0 }) as Record<
        string,
        unknown
      >;
      if (!passiveCard(config)) return null;
      return new TextEncoder().encode(JSON.stringify(config)).length <=
        64 * 1024
        ? config
        : null;
    }
  } catch {
    // Incomplete YAML is normal while typing. The browser clears its preview.
  }
  return null;
}
