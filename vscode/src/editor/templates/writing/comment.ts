import { everyTag } from "../tags.ts";

export type Edit = { start: number; end: number; text: string };

const header = /[:-] +(?:[!&]\S+ +)*[|>][-+\d]*[ \t]*(?:#.*)?$/;

const indentOf = (line: string) => line.search(/\S/);

// The column that every line of the block below a header has to pass.
function parentColumn(line: string) {
  const dashes = /^ *(?:- +)*/.exec(line)![0];
  return /[|>]/.test(line[dashes.length])
    ? dashes.lastIndexOf("-")
    : dashes.length;
}

// The lines of the | or > block around a line. This runs whenever the cursor
// moves, so it looks at indentation instead of parsing the file.
export function textBlock(lines: readonly string[], line: number) {
  // An empty line belongs to whatever is around it.
  let indent = lines[line]?.trim() ? indentOf(lines[line]) : Infinity;
  for (let above = line - 1; above >= 0 && indent > 0; above--) {
    const content = lines[above];
    if (!content.trim() || indentOf(content) >= indent) continue;
    const column = parentColumn(content);
    if (!header.test(content) || indent <= column) {
      indent = indentOf(content);
      continue;
    }

    let last = above;
    for (let below = above + 1; below < lines.length; below++) {
      if (!lines[below].trim()) continue;
      if (indentOf(lines[below]) <= column) break;
      last = below;
    }
    return line <= last ? { first: above + 1, last } : undefined;
  }
}

// Comment the selected lines of a template, or take the comments away. A # is
// plain text there, and would end up in the result.
export function toggleComment(source: string, from: number, to: number) {
  const tags = [...everyTag(source)].filter(({ finished }) => finished);
  const lineStart = (offset: number) =>
    source.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = (offset: number) => {
    const newline = source.indexOf("\n", offset);
    return newline < 0 ? source.length : newline;
  };
  const across = (offset: number) =>
    tags.find(({ start, end }) => start < offset && offset < end);

  // A comment cannot start or end halfway a tag, so take in all its lines.
  let start = lineStart(from);
  for (let tag; (tag = across(start));) start = lineStart(tag.start);
  const pieces: { start: number; end: number; text: string }[] = [];
  while (start <= to && start < source.length) {
    let end = lineEnd(start);
    for (let tag; (tag = across(end));) end = lineEnd(tag.end);
    const line = source.slice(start, end);
    const text = line.trim();
    if (text) {
      const first = start + line.indexOf(text);
      pieces.push({ start: first, end: first + text.length, text });
    }
    start = end + 1;
  }

  // Only the marks change, so the cursor stays where it is.
  const isComment = ({ start, end, text }: Edit) =>
    text.startsWith("{#") &&
    tags.some((tag) => tag.start === start && tag.end === end);
  if (pieces.every(isComment))
    return pieces.flatMap(({ start, end, text }): Edit[] => {
      const open = /^\{#[-+]? ?/.exec(text)![0].length;
      const close = / ?[-+]?#\}$/.exec(text.slice(open))![0].length;
      return [
        { start, end: start + open, text: "" },
        { start: end - close, end, text: "" },
      ];
    });

  // Comments cannot be inside each other.
  return pieces
    .filter(({ text }) => !text.includes("{#") && !text.includes("#}"))
    .flatMap(({ start, end }): Edit[] => [
      { start, end: start, text: "{# " },
      { start: end, end, text: " #}" },
    ]);
}
