import { type Document, isMap, isNode, isScalar, isSeq } from "yaml";

import type { Edit } from "../../yaml/spans.ts";

// An edit that puts back what was there before.
export type UndoEdit = Edit & { isBack?: true };

// What was typed, one edit after the other. Each one counts in the text that
// the ones before it left behind.
type TypedEdits = readonly Edit[];

// The same edit in the text of now. Nothing when there was typing in it, or
// right against it: only the person typing knows what it has to be then.
export function moveEdit(
  edit: UndoEdit,
  typed: TypedEdits,
): UndoEdit | undefined {
  let { start, end } = edit;
  for (const change of typed) {
    if (change.start > end) continue;
    if (change.end >= start && !isNextTo(edit, start, end, change)) return;
    const more = change.text.length - (change.end - change.start);
    start += more;
    end += more;
  }
  return { ...edit, start, end };
}

// Whole lines that come back go below whole lines that are new in that place.
// Those do not get in the way of each other.
const isNextTo = (edit: UndoEdit, start: number, end: number, change: Edit) =>
  !!edit.isBack &&
  start === end &&
  change.start === start &&
  change.end === start &&
  edit.text.endsWith("\n") &&
  change.text.endsWith("\n");

// Where a place in the text went. One that got deleted goes to where it was.
export function moveOffset(offset: number, typed: TypedEdits) {
  for (const { start, end, text } of typed)
    if (end <= offset) offset += text.length - (end - start);
    else if (start < offset) offset = start;
  return offset;
}

// The edits that undo these, in the text that they lead to.
export function wayBack(before: string, edits: readonly Edit[]): UndoEdit[] {
  let more = 0;
  return edits.map(({ start, end, text }) => {
    const back: UndoEdit = {
      isBack: true,
      start: start + more,
      end: start + more + text.length,
      text: before.slice(start, end),
    };
    more += text.length - (end - start);
    return back;
  });
}

// The names of the options around a place, from the outside in.
export function keysAt({ contents }: Document, offset: number) {
  const names: string[] = [];
  let node: unknown = contents;
  const isBefore = (child: unknown) =>
    isNode(child) && !!child.range && child.range[0] <= offset;
  for (;;)
    if (isMap(node)) {
      const pair = node.items.filter(({ key }) => isBefore(key)).at(-1);
      if (!pair) break;
      names.push(isScalar(pair.key) ? String(pair.key.value) : "");
      node = pair.value;
    } else if (isSeq(node)) {
      names.push("-");
      node = node.items.filter(isBefore).at(-1);
    } else break;
  return names.join("\n");
}
