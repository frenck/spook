import { isMap, isSeq, type YAMLMap } from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import { cardSlots } from "../card-position.ts";
import { referenceSource } from "../reference-source.ts";

export type PartSlot = {
  // The row from its dash on, up to the end of the line.
  start: number;
  end: number;
  indent: string;
  kind: "view" | "section" | "card";
  // What is on the line behind the dash.
  words: string;
};

// The words of a name, never a key, quoted text or a template.
const row = /^( *)(?:- *)?((?:[^\s#:"'{}[\]&*!|>%@`-][^#:"'{}[\]]*)?)$/;

function starts(list: unknown, position: number) {
  return (
    isSeq(list) &&
    list.items.some((item) => isMap(item) && item.range?.[0] === position)
  );
}

function* sections(root: YAMLMap) {
  const views = root.get("views", true);
  for (const view of isSeq(views) ? views.items : []) {
    if (!isMap(view)) continue;
    yield view.get("sections", true);
    const sidebar = view.get("sidebar", true);
    if (isMap(sidebar)) yield sidebar.get("sections", true);
  }
}

// Which list of a dashboard takes a new row here. Put one in, and see where
// the parser finds it.
export function partSlot(text: string, cursor: number): PartSlot | undefined {
  if (cursor < 0 || cursor > text.length) return;
  const line = lineStart(text, cursor);
  const newline = text.indexOf("\n", cursor);
  const end = newline < 0 ? text.length : newline;
  const match = row.exec(text.slice(line, end).replace(/\r$/, ""));
  if (!match) return;

  const [, indent, words] = match;
  const start = line + indent.length;
  const source = referenceSource(
    text.slice(0, start) + "- type: tile" + text.slice(end),
  );
  if (!source) return;
  const { root, safe } = source;
  const position = start + 2;
  const slot = { start, end, indent, words };

  if (starts(root.get("views", true), position))
    return { ...slot, kind: "view" };
  for (const list of sections(root))
    if (starts(list, position)) return { ...slot, kind: "section" };
  for (const card of cardSlots(root, safe))
    if (card.range?.[0] === position && card.items.length === 1)
      return { ...slot, kind: "card" };
}
