import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import type { DocumentKind } from "../../drafts/draft.ts";
import {
  rowLines,
  rowsAtIndent,
  selectedRows,
  type Rows,
} from "../../yaml/selected-rows.ts";
import { automationSlots } from "../automation-rows.ts";

export type RowEdit = {
  start: number;
  end: number;
  text: string;
  // Where the edited rows end up.
  cursor: number;
};
export type Operation = "up" | "down" | "duplicate" | "toggle" | "unwrap";

// The triggers, conditions or steps a selection touches.
export function editableRows(
  text: string,
  kind: DocumentKind | undefined,
  from: number,
  to: number,
): Rows | undefined {
  if (kind !== "automation" && kind !== "script") return;
  const { contents: root, errors } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (errors.length || !isMap(root)) return;
  if (root.has("use_blueprint") || root.has("sequence") !== (kind === "script"))
    return;

  const known = new Set<YAMLMap>();
  for (const [section, row] of automationSlots(root, kind))
    if (["trigger", "condition", "step"].includes(section)) known.add(row);
  return selectedRows(text, root, known, from, to);
}

// Comments right above a row are about that row.
function withComments(text: string, start: number, indent: number) {
  const comment = " ".repeat(indent) + "#";
  while (start > 0) {
    const above = text.lastIndexOf("\n", start - 2) + 1;
    if (!text.startsWith(comment, above)) break;
    start = above;
  }
  return start;
}

function move(text: string, rows: Rows, up: boolean): RowEdit | undefined {
  const { list, index, indent } = rows;
  const other = list.items[up ? index - 1 : index + rows.rows.length];
  const neighbor = rowLines(text, other);
  if (!neighbor) return;

  const own = { start: withComments(text, rows.start, indent), end: rows.end };
  const next = {
    start: withComments(text, neighbor.start, indent),
    end: neighbor.end,
  };
  const [first, second] = up ? [next, own] : [own, next];
  const gap = text.slice(first.end, second.start);
  // A comment in between that belongs to neither would end up with one.
  if (gap.trim()) return;

  const moved = text.slice(own.start, own.end);
  const upper = text.slice(second.start, second.end);
  const offset = rows.start - own.start;
  return {
    start: first.start,
    end: second.end,
    text: upper + gap + text.slice(first.start, first.end),
    cursor:
      first.start +
      offset +
      (up ? 0 : upper.length + gap.length) +
      moved.slice(offset).search(/\S/),
  };
}

function duplicate(text: string, { start, end, indent }: Rows): RowEdit {
  const newline = text.slice(0, end).includes("\r\n") ? "\r\n" : "\n";
  const copy = text.slice(start, end);
  return {
    start: end,
    end,
    text: newline + copy,
    cursor: end + newline.length + indent,
  };
}

function enabledPair(row: YAMLMap) {
  return row.items.find(({ key }) => isScalar(key) && key.value === "enabled");
}

// Whether every one of these rows is switched off. A template decides for
// itself, so then there is nothing to switch.
export function disabledRows({ rows }: Rows) {
  const values = rows.map((row) => row.get("enabled"));
  if (values.some((value) => value !== undefined && typeof value !== "boolean"))
    return;
  if (rows.some((row) => row.flow || row.has("<<"))) return;
  return values.every((value) => value === false);
}

function toggle(text: string, rows: Rows): RowEdit | undefined {
  const disabled = disabledRows(rows);
  if (disabled === undefined) return;

  const { start, end, indent } = rows;
  let result = text.slice(start, end);
  for (const row of [...rows.rows].reverse()) {
    const pair = enabledPair(row);
    const value = pair && isScalar(pair.value) ? pair.value.range : undefined;
    if (value) {
      const key = isScalar(pair!.key) ? pair!.key.range![0] : value[0];
      const line = text.lastIndexOf("\n", key - 1) + 1;
      const after = text.indexOf("\n", value[1]);
      const lineEnd = after < 0 ? text.length : after;
      const alone =
        !text.slice(line, key).trim() && !text.slice(value[1], lineEnd).trim();
      if (disabled && alone) {
        // On is what a row is without it, so the line can go.
        const from = line - 1 - start;
        const to = lineEnd - start;
        result = result.slice(0, from) + result.slice(to);
      } else
        result =
          result.slice(0, value[0] - start) +
          String(disabled) +
          result.slice(value[1] - start);
      continue;
    }
    if (disabled) continue;
    const at = rowLines(text, row)!.end - start;
    result =
      result.slice(0, at) +
      "\n" +
      " ".repeat(indent + 2) +
      "enabled: false" +
      result.slice(at);
  }
  return { start, end, text: result, cursor: start + indent };
}

// The only list of steps in a block. With an else, a second branch or a
// default, taking the steps out would run too many of them.
function stepsInside(row: YAMLMap) {
  const lists = ["then", "sequence", "parallel"].filter((key) => row.has(key));
  if (["else", "default", "repeat"].some((key) => row.has(key))) return;
  const branches = row.get("choose", true);
  if (isSeq(branches)) {
    const [branch] = branches.items;
    if (branches.items.length !== 1 || !isMap(branch)) return;
    return branch.get("sequence", true);
  }
  if (lists.length === 1) return row.get(lists[0], true);
}

function unwrap(text: string, rows: Rows): RowEdit | undefined {
  if (rows.rows.length !== 1) return;
  const { start, end, indent } = rows;
  const lines = rowsAtIndent(text, stepsInside(rows.rows[0]), indent);
  if (!lines) return;
  const newline = text.slice(start, end).includes("\r\n") ? "\r\n" : "\n";
  return { start, end, text: lines.join(newline), cursor: start + indent };
}

export function rowEdit(
  text: string,
  rows: Rows,
  operation: Operation,
): RowEdit | undefined {
  switch (operation) {
    case "up":
    case "down":
      return move(text, rows, operation === "up");
    case "duplicate":
      return duplicate(text, rows);
    case "toggle":
      return toggle(text, rows);
    case "unwrap":
      return unwrap(text, rows);
  }
}
