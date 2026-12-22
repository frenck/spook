import { isMap, isSeq } from "yaml";
import {
  rowsAtIndent,
  selectedRows,
  type Rows,
} from "../../yaml/selected-rows.ts";
import { cardSlots, stack } from "../card-position.ts";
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

// The cards of a stack on their own, in the place of that stack.
export function unwrapCards(text: string, { rows, indent, single }: Cards) {
  const [card] = rows;
  if (rows.length !== 1 || !stack(card.get("type"))) return;
  const cards = card.get("cards", true);
  if (single && isSeq(cards) && cards.items.length > 1) return;
  return rowsAtIndent(text, cards, indent)?.join("\n");
}

// What goes below a card to show it only sometimes. The condition is still to
// be chosen.
export function visibilityLines({ rows, indent }: Cards) {
  const [card] = rows;
  if (rows.length !== 1 || card.has("visibility")) return;
  const lead = "\n" + " ".repeat(indent + 2);
  return lead + "visibility:" + lead + "  - condition: ";
}
