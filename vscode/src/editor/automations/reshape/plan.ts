import type { DocumentKind } from "../../drafts/draft.ts";
import type { Rows } from "../../yaml/selected-rows.ts";
import { addOption, addOtherwise, asChoose, asIf } from "./blocks.ts";
import { combineSteps, splitStep } from "./combine.ts";
import { undoLater } from "./undo-later.ts";

export type ShapeEdit = {
  start: number;
  end: number;
  head: string;
  // With a tail, the cursor goes in between, on the placeholder if any.
  placeholder?: string;
  tail?: string;
  // Whether the next thing to do is picking a suggestion.
  suggest?: boolean;
  waitsFor?: string;
};

export type Shape =
  "combine" | "split" | "choose" | "if" | "otherwise" | "option" | "later";

// Every other form these steps can take, without changing what they do. The
// last three add something, and leave the cursor where it needs an answer.
export function reshapes(
  text: string,
  kind: DocumentKind | undefined,
  rows: Rows,
): [Shape, ShapeEdit][] {
  const found: [Shape, ShapeEdit | undefined][] = [
    ["combine", combineSteps(text, rows)],
    ["split", splitStep(text, rows)],
    ["choose", asChoose(text, rows)],
    ["if", asIf(text, rows)],
    ["otherwise", addOtherwise(rows)],
    ["option", addOption(text, rows)],
    ["later", undoLater(text, kind, rows)],
  ];
  return found.filter((entry): entry is [Shape, ShapeEdit] => !!entry[1]);
}
