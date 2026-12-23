import type { TextEditor } from "vscode";
import { lineBreaks, type Change } from "./moved-range.ts";

// The lines somebody is writing after this edit: where the text around a
// cursor ended up. An edit away from every cursor, like a fix or a formatter,
// is nobody writing. The lines written before it only move along.
export function writtenLines(
  editor: Pick<TextEditor, "selections">,
  changes: readonly Change[],
  previous: readonly number[] = [],
): number[] {
  const cursors = editor.selections.map(({ active }) => active.line);
  const written = new Set<number>();
  let moved = [...previous];
  let added = 0;
  const topDown = [...changes].sort(
    (a, b) =>
      a.range.start.line - b.range.start.line ||
      a.range.start.character - b.range.start.character,
  );
  for (const { range, text } of topDown) {
    const { start, end } = range;
    const breaks = lineBreaks(text);
    const last = start.line + added + breaks;

    // The editor reports its cursor before or after the edit it belongs to.
    if (
      cursors.some(
        (line) =>
          (line >= start.line && line <= end.line) ||
          (line >= start.line + added && line <= last),
      )
    )
      written.add(last);

    const change = breaks - (end.line - start.line);
    const from = end.line + added;
    moved = moved.map((line) => (line > from ? line + change : line));
    added += change;
  }
  return written.size ? [...written] : moved;
}
