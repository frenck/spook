import {
  isMap,
  isNode,
  isSeq,
  type Node,
  visit,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

export type Rows = {
  root: YAMLMap;
  list: YAMLSeq;
  // The place of the first row in the list.
  index: number;
  rows: YAMLMap[];
  // Whole lines, from the dash of the first row to the end of the last one.
  start: number;
  end: number;
  indent: number;
  lines: string[];
};

// The rows of a list that a selection touches. When it covers more than one
// level, take the rows on the level that holds all of it.
export function selectedRows(
  text: string,
  root: YAMLMap,
  known: ReadonlySet<unknown>,
  from: number,
  to: number,
): Rows | undefined {
  let found: Rows | undefined;
  visit(root, {
    Collection(_, node) {
      if (node.flow || node.tag || node.anchor) return visit.SKIP;
      if (!isSeq(node)) return;

      const touched = node.items.flatMap((item, index) => {
        const lines = rowLines(text, item);
        if (!lines || !isMap(item) || !known.has(item)) return [];
        return lines.start <= to && lines.end >= from
          ? [{ row: item, index, ...lines }]
          : [];
      });
      if (!touched.length) return;
      const [{ start, index }] = touched;
      const { end } = touched.at(-1)!;
      if (from < start || to > end) return;

      const lines = text.slice(start, end).split(/\r?\n/);
      found = {
        root,
        list: node,
        index,
        rows: touched.map(({ row }) => row),
        start,
        end,
        indent: lines[0].indexOf("-"),
        lines,
      };
    },
  });
  return found;
}

// The lines of a row on its own, without the line break behind it. A row that
// shares its first line with something else has none.
export function rowLines(text: string, row: unknown) {
  if (!isNode(row) || !row.range) return;
  const start = text.lastIndexOf("\n", row.range[0] - 1) + 1;
  if (!/^ *- +$/.test(text.slice(start, row.range[0]))) return;

  const last = row.range[0] + content(text, row);
  const newline = text.indexOf("\n", last);
  const end = newline < 0 ? text.length : newline;
  return { start, end: text[end - 1] === "\r" ? end - 1 : end };
}

function content(text: string, { range }: Node) {
  return text.slice(range![0], range![1]).trimEnd().length;
}

// The rows of a list as they would be one level or more to the left or right.
export function rowsAtIndent(text: string, list: unknown, indent: number) {
  if (!isSeq(list) || list.flow || list.tag || list.anchor) return;
  const spans = list.items.map((item) => rowLines(text, item));
  const first = spans[0];
  const last = spans.at(-1);
  if (!first || !last || spans.includes(undefined)) return;

  const lines = text.slice(first.start, last.end).split(/\r?\n/);
  const extra = lines[0].indexOf("-") - indent;
  if (extra < 0) return lines.map((line) => line && " ".repeat(-extra) + line);
  // A line further to the left has nothing to take away.
  if (lines.some((line) => line.trim() && line.search(/\S/) < extra)) return;
  return lines.map((line) => line.slice(extra));
}
