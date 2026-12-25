import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { lineStart } from "../yaml/lines.ts";
import { referenceSource } from "./reference-source.ts";

export function stack(type: unknown) {
  return (
    type === "grid" || type === "horizontal-stack" || type === "vertical-stack"
  );
}

// Only cards accept card types. Badges, entity rows and picture elements
// have their own type lists, even when they are nested in a card. For all of
// them together, see `dashboardCards` in layout.ts.
export function* cardSlots(root: YAMLMap, safe: ReadonlySet<YAMLMap>) {
  function* list(node: unknown) {
    if (isSeq(node))
      for (const item of node.items)
        if (isMap(item) && safe.has(item)) yield item;
  }
  function* card(node: unknown): Generator<YAMLMap> {
    if (!isMap(node) || !safe.has(node)) return;
    yield node;
    const type = node.get("type");
    if (stack(type)) {
      for (const nested of list(node.get("cards", true))) yield* card(nested);
    } else if (type === "conditional" || type === "entity-filter")
      yield* card(node.get("card", true));
  }
  for (const view of list(root.get("views", true))) {
    const header = view.get("header", true);
    if (isMap(header) && safe.has(header))
      yield* card(header.get("card", true));
    for (const item of list(view.get("cards", true))) yield* card(item);
    for (const owner of [view, view.get("sidebar", true)]) {
      if (!isMap(owner) || !safe.has(owner)) continue;
      for (const section of list(owner.get("sections", true))) {
        if (section.has("type") && section.get("type") !== "grid") continue;
        for (const item of list(section.get("cards", true))) yield* card(item);
      }
    }
  }
}

export function cardPosition(text: string, offset: number) {
  if (offset < 0 || offset > text.length) return;
  const before = text.slice(lineStart(text, offset), offset);
  const match =
    /(?:^ *(?:- +)?|[{,] *)(?:type|'type'|"type"):( *)(["']?)([\w:.-]*)$/.exec(
      before,
    );
  if (!match) return;
  const [, gap, quote, left] = match;
  if (!gap && quote) return;
  const right = /^[\w:.-]*/.exec(text.slice(offset))![0];
  const word = left + right;
  if (word && !/^(?:custom:)?[\w.-]*$/.test(word)) return;
  const start = offset - left.length;
  const end = offset + right.length;
  const closed = quote && text[end] === quote;
  const tail = text.slice(end + (closed ? 1 : 0));
  if (!/^(?: *(?:[,}]|\r?\n|$)| +#)/.test(tail)) return;
  const space = gap ? "" : " ";
  const head = text.slice(0, start - quote.length) + space;
  const source = referenceSource(head + "tile" + tail);
  if (!source) return;
  for (const row of cardSlots(source.root, source.safe)) {
    const type = row.get("type", true);
    if (
      isScalar(type) &&
      type.range?.[0] === head.length &&
      type.value === "tile"
    )
      return {
        start,
        end,
        word,
        prefix: quote ? "" : space,
        suffix: closed ? "" : quote,
      };
  }
}
