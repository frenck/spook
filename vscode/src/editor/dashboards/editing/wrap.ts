import { isMap, isScalar, isSeq } from "yaml";
import {
  rowLines,
  rowsAtIndent,
  selectedRows,
  type Rows,
} from "../../yaml/selected-rows.ts";
import { cardSlots, stack } from "../card-position.ts";
import { commentsIn } from "../live-preview/check.ts";
import { referenceSource } from "../reference-source.ts";
import { viewLayout } from "./cards.ts";

export const stacks = ["horizontal-stack", "vertical-stack", "grid"] as const;
export type Stack = (typeof stacks)[number];

export type Cards = Rows & {
  // A panel view has room for exactly one card.
  single: boolean;
};

// The cards a selection touches.
export function selectedCards(
  text: string,
  from: number,
  to: number,
): Cards | undefined {
  const source = referenceSource(text);
  if (!source) return;
  const { root, safe } = source;
  const found = selectedRows(
    text,
    root,
    new Set(cardSlots(root, safe)),
    from,
    to,
  );
  if (!found) return;

  const views = root.get("views", true);
  const single =
    isSeq(views) &&
    views.items.some((view) => {
      if (!isMap(view) || viewLayout(view) !== "panel") return false;
      const cards: unknown = view.get("cards", true);
      return cards === found.list;
    });
  return { ...found, single };
}

export function wrapCards({ indent, lines }: Cards, type: Stack) {
  const lead = " ".repeat(indent);
  return [
    lead + "- type: " + type,
    lead + "  cards:",
    ...lines.map((line) => line && "    " + line),
  ].join("\n");
}

// How a stack puts its cards together. That has no meaning without the stack.
// Anything else does, like when to show it.
const arrangement = [
  "type",
  "cards",
  "title",
  "columns",
  "square",
  "grid_options",
  "layout_options",
  "view_layout",
];

// The comments right above the first card of a stack are about that card.
function commentsAbove(text: string, list: unknown, indent: number) {
  const first = isSeq(list) && rowLines(text, list.items[0]);
  if (!first) return [];
  const above = text.slice(0, first.start).split(/\r?\n/).slice(0, -1);
  let from = above.length;
  while (from && /^\s*#/.test(above[from - 1])) from--;
  return above.slice(from).map((line) => " ".repeat(indent) + line.trimStart());
}

// The cards of a stack on their own, in the place of that stack. Not when
// something that somebody wrote would go with it.
export function unwrapCards(text: string, found: Cards) {
  const { rows, indent, single, start, end } = found;
  const [card] = rows;
  if (rows.length !== 1 || !stack(card.get("type"))) return;
  if (
    !card.items.every(
      ({ key }) => isScalar(key) && arrangement.includes(String(key.value)),
    )
  )
    return;
  const cards = card.get("cards", true);
  if (single && isSeq(cards) && cards.items.length > 1) return;

  const lines = rowsAtIndent(text, cards, indent);
  if (!lines) return;
  const result = [...commentsAbove(text, cards, indent), ...lines].join("\n");
  const before = commentsIn(text.slice(start, end));
  return commentsIn(result).length === before.length ? result : undefined;
}

// What goes below a card to show it only sometimes. The condition is still to
// be chosen.
export function visibilityLines({ rows, indent }: Cards) {
  const [card] = rows;
  if (rows.length !== 1 || card.has("visibility")) return;
  const lead = "\n" + " ".repeat(indent + 2);
  return lead + "visibility:" + lead + "  - condition: ";
}
