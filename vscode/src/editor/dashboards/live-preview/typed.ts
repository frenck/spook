import { isMap, isNode, isScalar, isSeq, type Document } from "yaml";
import type { Edit } from "./text-change.ts";

// An edit that puts back what was there before.
export type Back = Edit & { isBack?: true };

// What somebody typed, one after the other. Each one counts in the text that
// the ones before it left behind.
export type Typed = readonly Edit[];

// The same edit in the text of now. Nothing when somebody typed in it, or
// right against it: only they know what it has to be then.
export function moveEdit(edit: Back, typed: Typed): Back | undefined {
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

// Whole lines that somebody deleted come back below whole lines that are new in
// that place. Those do not get in the way of each other.
const isNextTo = (edit: Back, start: number, end: number, change: Edit) =>
  !!edit.isBack &&
  start === end &&
  change.start === start &&
  change.end === start &&
  edit.text.endsWith("\n") &&
  change.text.endsWith("\n");

// Where a place in the text went. One that got deleted goes to where it was.
export function moveOffset(offset: number, typed: Typed) {
  for (const { start, end, text } of typed)
    if (end <= offset) offset += text.length - (end - start);
    else if (start < offset) offset = start;
  return offset;
}

// Everything between the first and the last difference.
export function difference(before: string, after: string): Edit {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start++;
  let same = 0;
  while (
    same < shortest - start &&
    before[before.length - 1 - same] === after[after.length - 1 - same]
  )
    same++;
  return {
    start,
    end: before.length - same,
    text: after.slice(start, after.length - same),
  };
}

// The edits that undo these, in the text that they lead to.
export function wayBack(before: string, edits: readonly Edit[]): Back[] {
  let more = 0;
  return edits.map(({ start, end, text }) => {
    const back: Back = {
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
