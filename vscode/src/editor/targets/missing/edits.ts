import { replacementText } from "../target-repairs.ts";
import type { MissingItem } from "./items.ts";

export type Replacement = { item: MissingItem; id: string };
type Edit = { start: number; end: number; text: string };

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

export function appliedText(text: string, edits: Edit[]) {
  let result = "";
  let position = 0;
  for (const edit of edits) {
    result += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return result + text.slice(position);
}

// Where an ID is still written: a comment, an anchor, or a template that is
// too clever to be sure about. The ID of a place is also just a word.
export function otherMentions(text: string, replacements: Replacement[]) {
  const word = /[\p{L}\p{M}\p{N}_]/u;
  let count = 0;
  for (const { item } of replacements) {
    if (item.kind !== "entity" && item.kind !== "device") continue;
    const { id } = item;
    for (
      let start = text.indexOf(id);
      start >= 0;
      start = text.indexOf(id, start + id.length)
    ) {
      const before = text[start - 1] ?? "";
      const after = text[start + id.length] ?? "";
      if (!word.test(before) && !word.test(after)) count++;
    }
  }
  return count;
}
