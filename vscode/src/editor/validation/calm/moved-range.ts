import { Range, type TextDocumentContentChangeEvent } from "vscode";

export type Change = Pick<TextDocumentContentChangeEvent, "range" | "text">;
type Place = { line: number; character: number };
type Span = { start: Place; end: Place };

function before(a: Place, b: Place) {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

function samePlace(a: Place, b: Place) {
  return a.line === b.line && a.character === b.character;
}

export function sameRange(a: Span, b: Span) {
  return samePlace(a.start, b.start) && samePlace(a.end, b.end);
}

export function lineBreaks(text: string) {
  return text.split("\n").length - 1;
}

// Enter right behind or in front of a range moves it, or the text after it.
// Any other edit against its edge changes what it is about.
function touches({ range, text }: Change, { start, end }: Range) {
  if (before(end, range.start) || before(range.end, start)) return false;
  if (!text.includes("\n")) return true;
  return before(range.start, end) && before(start, range.end);
}

// Everything below a paste asks this about the same text, and that can be a
// whole file.
const sizes = new WeakMap<Change, { breaks: number; last: number }>();

export function sizeOf(change: Change) {
  let size = sizes.get(change);
  if (!size) {
    const { text } = change;
    const last = text.length - (text.lastIndexOf("\n") + 1);
    size = { breaks: lineBreaks(text), last };
    sizes.set(change, size);
  }
  return size;
}

function movedPlace({ line, character }: Place, change: Change) {
  const { start, end } = change.range;
  const { breaks, last } = sizeOf(change);
  if (line !== end.line)
    return { line: line + breaks - (end.line - start.line), character };
  return {
    line: start.line + breaks,
    character:
      character - end.character + last + (breaks ? 0 : start.character),
  };
}

// Where a range is after an edit, or nothing when the edit touches it. One
// event lists its changes against the text from before all of them.
export function movedRange(
  range: Range,
  changes: readonly Change[],
): Range | undefined {
  if (changes.some((change) => touches(change, range))) return;
  let { start, end }: { start: Place; end: Place } = range;
  const bottomUp = [...changes].sort((a, b) =>
    before(a.range.start, b.range.start) ? 1 : -1,
  );
  for (const change of bottomUp) {
    if (before(start, change.range.end)) continue;
    start = movedPlace(start, change);
    end = movedPlace(end, change);
  }
  if (sameRange({ start, end }, range)) return range;
  return new Range(start.line, start.character, end.line, end.character);
}
