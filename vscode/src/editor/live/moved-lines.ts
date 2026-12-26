import type { TextDocumentContentChangeEvent } from "vscode";

import type { SourceLines } from "./observers.ts";

type Source = { lineCount: number; lineAt(line: number): { text: string } };
type Change = Pick<
  TextDocumentContentChangeEvent,
  "range" | "rangeOffset" | "rangeLength" | "text"
>;

const indentation = (text: string) => text.length - text.trimStart().length;

const addedLines = ({ range: { start, end }, text }: Change) =>
  text.split("\n").length - 1 - (end.line - start.line);

// Enter at the end of a line only makes room. Nothing was said there yet.
// Halfway a line, the rest of that line comes along.
function makesRoom(doc: Source, { range, rangeLength, text }: Change) {
  const next = range.start.line + 1;
  return (
    !rangeLength &&
    /^\r?\n[ \t]*$/.test(text) &&
    next < doc.lineCount &&
    !doc.lineAt(next).text.trim()
  );
}

// A line typed right below a block, and deeper than its first line, belongs to
// that block as well.
function continues(doc: Source, block: SourceLines, line: number) {
  if (line <= block.endLine || line >= doc.lineCount) return false;
  const { text } = doc.lineAt(line);
  if (
    !text.trim() ||
    indentation(text) <= indentation(doc.lineAt(block.line).text)
  )
    return false;
  for (let between = block.endLine + 1; between < line; between++)
    if (doc.lineAt(between).text.trim()) return false;
  return true;
}

// Whole lines that came or went in front of a block leave it as it was.
function isAbove({ range, text }: Change, line: number) {
  const { start, end } = range;
  if (end.line !== line) return end.line < line;
  return !end.character && (text ? text.endsWith("\n") : !start.character);
}

// Where a block is after one edit, or nothing when the edit changes it.
function movedLines(doc: Source, block: SourceLines, change: Change) {
  const { start, end } = change.range;
  const { line, endLine } = block;
  const above = isAbove(change, line);
  if (
    !above &&
    start.line <= endLine &&
    end.line >= line &&
    !makesRoom(doc, change)
  )
    return;

  const added = addedLines(change);
  const next = {
    line: above ? line + added : line,
    endLine: above || start.line < endLine ? endLine + added : endLine,
  };
  return continues(doc, next, start.line) ? undefined : next;
}

// A template is one value on a line. Only an edit in or against it counts.
function movedTemplate(
  doc: Source,
  { line, endLine }: SourceLines,
  [from, to]: [number, number],
  change: Change,
): SourceLines | undefined {
  const { rangeOffset, rangeLength, text } = change;
  const end = rangeOffset + rangeLength;
  const added = addedLines(change);
  const shift = text.length - rangeLength;
  if (end < from || (end === from && isAbove(change, line)))
    return {
      line: line + added,
      endLine: endLine + added,
      templateRange: [from + shift, to + shift],
    };
  if (rangeOffset > to || (rangeOffset === to && makesRoom(doc, change)))
    return { line, endLine, templateRange: [from, to] };
}

export function movedBlock(
  doc: Source,
  block: SourceLines,
  changes: readonly Change[],
) {
  // One event lists its changes against the text from before all of them. From
  // the bottom up, each still finds the text above it where it was.
  const bottomUp = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
  let current: SourceLines | undefined = block;
  // The document has all of them already, so its lines are further down.
  let above = bottomUp.reduce((sum, change) => sum + addedLines(change), 0);
  for (const change of bottomUp) {
    if (!current) return;

    above -= addedLines(change);
    const shift = above;
    const source: Source = {
      lineCount: doc.lineCount - shift,
      lineAt: (line: number) => doc.lineAt(line + shift),
    };
    current = current.templateRange
      ? movedTemplate(source, current, current.templateRange, change)
      : movedLines(source, current, change);
  }
  return current;
}
