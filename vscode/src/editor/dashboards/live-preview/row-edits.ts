import type { YAMLMap, YAMLSeq } from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import type { Edit, Span } from "../../yaml/spans.ts";
import { itemLines, linesText, type Piece } from "./lines.ts";
import { hasComment, rangeIn, trimmedEnd, type Unit } from "./places.ts";
import { Refusal } from "./refusal.ts";

// One of the items a list gets: the one that was at an index, or a new one.
export type Row = { index: number } | { piece: Piece };

// Takes items out of a list with lines of their own, and puts new ones in.
export function itemEdits(
  text: string,
  all: Unit[],
  gone: number[],
  rows: Row[],
): Edit[] {
  const lead = (unit: Unit) => text.slice(unit.lead, unit.start);
  // With a blank line between the cards, a new one gets one as well.
  const blank =
    all
      .slice(1)
      .map(lead)
      .find((lines) => !hasComment(lines)) ?? "";
  const line = lineStart(text, all[0].content);
  const dash = text.slice(line).search(/\S/);
  const gap = Math.max(1, all[0].content - line - dash - 1);
  const indent = " ".repeat(dash);

  const edits: Edit[] = [];
  for (const index of gone) {
    const unit = all[index];
    const from = index && !hasComment(lead(unit)) ? unit.lead : unit.start;
    edits.push({ start: from, end: unit.end, text: "" });
  }

  let before = false;
  let waiting: string[] = [];
  function put(offset: number, isLast: boolean, first: boolean) {
    if (!waiting.length) return;
    const lines = waiting.map((item, index) =>
      index || before ? blank + item : item,
    );
    // Nothing separated the first one from what it now stands above.
    const after = !isLast && first ? blank : "";
    edits.push({ start: offset, end: offset, text: lines.join("") + after });
    waiting = [];
    before = true;
  }

  for (const row of rows) {
    if ("piece" in row) {
      waiting.push(linesText(itemLines(row.piece, gap), indent));
      continue;
    }

    const { index } = row;
    const unit = all[index];
    const hadAny = before || waiting.length > 0;
    put(index ? unit.lead : unit.start, false, !index);
    // The first one of a list has no blank line above it.
    if (!hadAny && index && lead(unit) && !hasComment(lead(unit)))
      edits.push({ start: unit.lead, end: unit.start, text: "" });
    before = true;
  }
  put(all[all.length - 1].end, true, false);
  return edits;
}

// Takes fields out of a mapping. At least one of them stays.
export function dropFields(text: string, all: Unit[], gone: number[]): Edit[] {
  const drop = (indexes: number[]) =>
    indexes.map((index) => ({
      start: all[index].start,
      end: all[index].end,
      text: "",
    }));

  const first = all[0].content;
  const line = lineStart(text, first);
  const stays = all.findIndex((_, index) => !gone.includes(index));
  if (!stays || !text.slice(line, first).trim()) return drop(gone);
  if (stays < 0) throw new Refusal("unsafe");

  // The first one shares its line with the dash of a list. The next field
  // moves up to it, unless there is a comment in between: that stays below
  // the dash.
  const { end } = all[stays - 1];
  const { content } = all[stays];
  const rest = drop(gone.filter((index) => index > stays));
  if (hasComment(text.slice(end, content)))
    return [
      { start: trimmedEnd(text, line, first), end: end - 1, text: "" },
      ...rest,
    ];
  return [{ start: first, end: content, text: "" }, ...rest];
}

// The same between brackets, where the commas have to be right. Every new one
// goes in front of what was at its index.
export function flowEdits(
  text: string,
  node: YAMLSeq | YAMLMap,
  places: Span[],
  gone: number[],
  added: { index: number; text: string }[],
): Edit[] {
  const lastPlace = places.length - 1;
  const lastStays = places.reduce(
    (last, _, at) => (gone.includes(at) ? last : at),
    -1,
  );
  if (lastStays < 0) {
    const [open, close] = rangeIn(node);
    const [start, end] = places.length
      ? [places[0].start, places[lastPlace].end]
      : [open + 1, close - 1];
    return [{ start, end, text: added.map((item) => item.text).join(", ") }];
  }

  const edits: Edit[] = [];
  const last = places[lastStays];
  const between =
    places.length > 1 ? text.slice(places[0].end, places[1].start) : ", ";
  for (const at of gone)
    if (at < lastStays)
      edits.push({
        start: places[at].start,
        end: places[at + 1].start,
        text: "",
      });
  if (lastStays < lastPlace)
    edits.push({ start: last.end, end: places[lastPlace].end, text: "" });

  for (const { index, text: item } of added)
    if (index > lastStays)
      edits.push({ start: last.end, end: last.end, text: between + item });
    else {
      const { start } = places[index];
      edits.push({ start, end: start, text: item + between });
    }
  return edits;
}
