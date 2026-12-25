import type { TextDocument, TextDocumentContentChangeEvent } from "vscode";

// A document, and where the cursor was when its outline was asked for.
// A linked file resolves to the automation or script at that offset.
export type Target = { doc: TextDocument; offset: number };
export type Pin = Target & {
  section?: { kind: "automation" | "script"; end: number };
};

// Linked files can have many siblings. Track both ends so a replacement or
// split cannot silently transfer the pin to a different automation or script.
export function movePin(
  pin: Pin,
  changes: readonly TextDocumentContentChangeEvent[],
) {
  if (!pin.section) return pin;
  let start = pin.offset;
  let end = pin.section.end;
  // All ranges refer to the document before this batch of edits.
  for (const change of [...changes].sort(
    (a, b) => b.rangeOffset - a.rangeOffset,
  )) {
    const from = change.rangeOffset;
    const to = from + change.rangeLength;
    const delta = change.text.length - change.rangeLength;
    if (to <= start) {
      start += delta;
      end += delta;
    } else if (from < end) {
      if (from < start || to > end || (from === start && to === end)) return;
      end += delta;
    }
  }
  return { doc: pin.doc, offset: start, section: { ...pin.section, end } };
}
