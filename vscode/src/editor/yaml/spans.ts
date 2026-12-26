import { lineStart } from "./lines.ts";

// A part of a text, counted from its start.
export type Span = { start: number; end: number };
export type Edit = Span & { text: string };

export function column(text: string, offset: number) {
  return offset - lineStart(text, offset);
}

export function shifted({ start, end }: Span, by: number): Span {
  return { start: start + by, end: end + by };
}

// The text with all edits in it. Each one counts from the start of the text
// as it is now, so the order they come in does not matter. They may not
// overlap.
export function applyEdits(text: string, edits: readonly Edit[]) {
  const inOrder = [...edits].sort(
    (one, other) => one.start - other.start || one.end - other.end,
  );
  let result = "";
  let at = 0;
  for (const edit of inOrder) {
    result += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return result + text.slice(at);
}

// One edit around everything between the first and the last difference.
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
