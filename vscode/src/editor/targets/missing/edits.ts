import type { Edit } from "../../yaml/spans.ts";
import { replacementText } from "../target-repairs.ts";
import { mentions } from "../text-edits.ts";
import type { MissingItem } from "./items.ts";

export type Replacement = { item: MissingItem; id: string };

export function replacementEdits(
  text: string,
  replacements: Replacement[],
): Edit[] {
  return replacements
    .flatMap(({ item, id }) => [
      ...item.refs.map(({ start, end }) => ({
        start,
        end,
        text: replacementText(text, start, id),
      })),
      // The quotes here belong to the template, and an entity ID needs no more.
      ...item.templates.map(({ start, end }) => ({ start, end, text: id })),
    ])
    .sort((a, b) => a.start - b.start);
}

// Unlike for what is ignored, a hyphen ends a name here. This only says that
// something is left to look at, so one too many is fine.
const partOfName = /[\p{L}\p{M}\p{N}_]/u;

// Where an ID is still written: a comment, an anchor, or a template that is
// too clever to be sure about. The ID of a place is also just a word.
export function otherMentions(text: string, replacements: Replacement[]) {
  let count = 0;
  for (const { item } of replacements)
    if (item.kind === "entity" || item.kind === "device")
      count += mentions(text, item.id, partOfName);
  return count;
}
