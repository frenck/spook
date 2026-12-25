import {
  isCollection,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

import { mapping } from "../../../protocol/values.ts";
import { lineStart } from "../../yaml/lines.ts";
import type { Span } from "../../yaml/spans.ts";
import type { Edit } from "../../yaml/spans.ts";
import { commentsIn } from "./check.ts";
import { joined } from "./edits.ts";
import {
  fieldLines,
  flowText,
  indented,
  itemLines,
  linesText,
  type Piece,
  scalarInFlow,
  scalarLines,
  step,
} from "./lines.ts";
import {
  flowPlaces,
  hasComment,
  lineAfter,
  listIndentIn,
  placesIn,
  trimmedEnd,
  type Unit,
  valueStart,
} from "./places.ts";
import { type Entry, type Plan, planChange } from "./plan.ts";
import { Refusal } from "./refusal.ts";
import { dropFields, flowEdits, itemEdits, type Row } from "./row-edits.ts";
import type { Part, Shown } from "./shown.ts";
import { pieceOf, sourcesIn } from "./sources.ts";

export type TextChange = {
  edits: Edit[];
  // What went on purpose, and the values that somebody replaced.
  gone: Span[];
  replaced: Span[];
  // What looked the same as something that went or was copied. With other text
  // in one of those by now, it could be about the wrong one.
  guessed: Span[];
};

type At = NonNullable<Part["at"]>;
type ItemAt = Extract<At, { list: YAMLSeq }>;
type FieldAt = Extract<At, { map: YAMLMap }>;

// A field that was not there, with its lines when those are known.
type Added = { key: string; value: unknown; after?: string; piece?: Piece };

// Writes the YAML for a dashboard, from a text that ends with a line break and
// only has the short kind of those.
export function writeChange(
  text: string,
  shown: Shown,
  next: unknown,
  // Somebody deleted it, and now it is back. Its own text says more than what
  // the page has of it.
  sourceBefore: (value: unknown) => Piece | undefined,
): TextChange {
  const dropped: Span[] = [];
  const replaced: Span[] = [];
  const guessed: Span[] = [];
  const comments = commentsIn(text);
  const places = placesIn(text);
  const { units, placeOf } = places;
  const findSource = sourcesIn(text, shown, places);
  const listIndent = listIndentIn(text, shown.root.node, step);

  const hasNote = (start: number, end: number) =>
    comments.some(({ at }) => at >= start && at < end);

  function sourceFor(value: unknown) {
    const found = findSource(value);
    if (found) guessed.push(...found.alike);
    return found?.piece;
  }

  // What the page does not know of a card: it helps to tell two of them apart.
  function behind(part: Part) {
    const { node, left = [] } = part;
    const range = placeOf(part);
    return {
      meaning: shown.meaning(node!),
      left: left
        .flatMap(({ key, value }) => [key, value])
        .map((part) => (isNode(part) ? shown.meaning(part) : ""))
        .join(),
      comments: comments
        .filter(({ at }) => at >= range.start && at < range.end)
        .map(({ what }) => what),
    };
  }

  // From here: the lines for something that gets a place in the YAML.

  function pieceFor(value: unknown): Piece {
    const inline = (lines: string[]): Piece => ({
      comments: [],
      lines,
      block: false,
      isList: false,
    });
    if (Array.isArray(value)) {
      if (!value.length) return inline(["[]"]);
      return {
        comments: [],
        lines: value.flatMap((item) => itemLines(pieceFor(item), 1)),
        block: true,
        isList: true,
      };
    }
    if (!mapping(value)) return inline(scalarLines(value));

    const before = sourceFor(value) ?? sourceBefore(value);
    if (before) return before;
    const fields = Object.entries(value).filter(
      ([, child]) => child !== undefined,
    );
    if (!fields.length) return inline(["{}"]);
    return {
      comments: [],
      lines: fields.flatMap(([key, child]) =>
        fieldLines(key, pieceFor(child), listIndent),
      ),
      block: true,
      isList: false,
    };
  }

  const pieceIn = (entry: Exclude<Entry, { kind: "stays" }>) =>
    entry.kind === "moves"
      ? pieceOf(text, places, entry.part, () =>
          joined(editsFor(entry.part, entry.plan)),
        )
      : pieceFor(entry.value);

  // The lines for a list that was not there yet, or empty.
  function listOf(entries: Entry[]): Piece {
    const lines = entries.flatMap((entry) =>
      // What Spook made up is not in the YAML.
      entry.kind === "stays" ? [] : itemLines(pieceIn(entry), 1),
    );
    if (!lines.length) return pieceFor([]);
    return { comments: [], lines, block: true, isList: true };
  }

  // From here: the edits for something that is in the YAML.

  function editsFor(part: Part, plan: Plan): Edit[] {
    switch (plan.kind) {
      case "same":
        return [];
      case "replace":
        return replace(part, plan.value);
      case "map":
        return mapEdits(part, plan);
      case "list":
        return listEdits(part, plan);
    }
  }

  function replace(part: Part, value: unknown, instead?: Piece): Edit[] {
    const { at, node, fixed } = part;
    if (fixed) throw new Refusal("elsewhere");
    if (!at) throw new Refusal("unsafe");
    // A tag of YAML itself goes for the new value as well.
    if (isScalar(node) && node.tag)
      if (typeof value !== "string" || !node.tag.endsWith(":str"))
        throw new Refusal("unsafe");

    const inFlow = "list" in at ? at.list.flow : at.map.flow;
    if (inFlow) {
      if (!node?.range) throw new Refusal("unsafe");
      const [start, end] = node.range;
      replaced.push({ start, end });
      const isPlain = !Array.isArray(value) && !mapping(value);
      const inside = isPlain ? scalarInFlow(value, node) : flowText(value);
      return [{ start, end, text: inside }];
    }

    const piece =
      instead ??
      (isCollection(node) || Array.isArray(value) || mapping(value)
        ? pieceFor(value)
        : { ...pieceFor(null), lines: scalarLines(value, node) });
    if (isBlockText(node)) {
      // What somebody wrote behind the sign for more lines stays there.
      const start = node.range![0];
      const header = comments.find(
        ({ at }) => at >= start && at < lineAfter(text, start),
      );
      if (header) piece.lines[0] += ` ${header.what}`;
    }
    return "list" in at
      ? replaceItem(at, node, piece)
      : replaceField(at, node, piece);
  }

  // A block of text ends with its line break, which stays.
  const isBlockText = (node?: Node): node is Node =>
    isScalar(node) && !!node.type?.startsWith("BLOCK_");

  function replaceItem(at: ItemAt, node: Node | undefined, piece: Piece) {
    const nested = isCollection(node);
    const unit = units(at.list)[at.index];
    const line = lineStart(text, unit.content);
    const dash = text.slice(line).search(/\S/);
    const gap = unit.content - line - dash - 1;
    const start = node?.range?.[0] ?? unit.content;
    const end = trimmedEnd(text, start, node?.range?.[1] ?? unit.content);
    if (nested && hasNote(start, end)) throw new Refusal("unsafe");
    replaced.push({ start, end });

    const lines = itemLines({ ...piece, comments: [] }, gap);
    return [
      {
        start: nested ? unit.content : start,
        end: endWithTail(lines, end),
        text: indented(lines, " ".repeat(dash))
          .join("\n")
          .trimStart()
          .slice(1 + gap),
      },
    ];
  }

  function replaceField(at: FieldAt, node: Node | undefined, piece: Piece) {
    const nested = isCollection(node);
    const colon = valueStart(at.map, at.pair);
    const head = isScalar(at.pair.key) ? at.pair.key.range![0] : 0;
    const indent = " ".repeat(head - lineStart(text, head));
    const start = node?.range?.[0] ?? colon;
    const last = Math.max(colon, node?.range?.[1] ?? colon);
    const end = trimmedEnd(text, colon, last);
    if (nested && hasNote(start, end)) throw new Refusal("unsafe");
    replaced.push({ start, end });

    const lines = fieldLines("k", piece, listIndent);
    const until = endWithTail(lines, end);
    const after = indented(lines, indent)
      .join("\n")
      .slice(indent.length + 2);
    const isOnLine = !nested && !isBlockText(node) && !piece.block;
    if (isOnLine && start > colon && end > start)
      return [{ start, end: until, text: after.trimStart() }];
    if (hasNote(colon, start)) throw new Refusal("unsafe");
    return [{ start: colon, end: until, text: after }];
  }

  // A comment behind a value stays on that line when the value gets more of
  // them. Returns where the text ends that these lines take the place of.
  function endWithTail(lines: string[], end: number) {
    const tail = comments.find(
      ({ at }) => at >= end && at < lineAfter(text, end),
    );
    if (!tail || lines.length < 2) return end;
    lines[0] += ` ${tail.what}`;
    return tail.at + tail.what.length;
  }

  // Nothing is left in a list or mapping: there is no way to write that but
  // with brackets.
  function replaceWhole(part: Part, empty: string): Edit[] {
    const { at, node } = part;
    if (!at || !node?.range || !(isMap(node) || isSeq(node)))
      throw new Refusal("unsafe");
    const all = units(node);
    if (all.some(({ lead, start }) => hasComment(text.slice(lead, start))))
      throw new Refusal("unsafe");
    const end = all.at(-1)!.end - 1;
    if ("list" in at) {
      const { content } = units(at.list)[at.index];
      return [{ start: content, end, text: empty }];
    }
    const colon = valueStart(at.map, at.pair);
    // A comment behind the name of the list stays behind it.
    const line = text.indexOf("\n", colon);
    const behind = text.slice(colon, line);
    return [{ start: colon, end, text: ` ${empty}${behind.trimEnd()}` }];
  }

  function mapEdits(
    part: Part,
    { changed, removed, added: fresh }: Extract<Plan, { kind: "map" }>,
  ): Edit[] {
    const node = part.node;
    if (!isMap(node)) throw new Refusal("unsafe");
    let added: Added[] = fresh;
    const edits = changed.flatMap(({ part: field, key, plan }) => {
      // The cards of a section that only has a title are not written yet.
      if (field.node || field.at || plan.kind !== "list")
        return editsFor(field, plan);
      added = [
        ...added,
        { key, value: [], piece: listOf(plan.entries), after: undefined },
      ];
      return plan.removed.flatMap((item) => dropTitle(node, item));
    });

    const pairOf = (name: string) =>
      node.items.findIndex(({ key }) => isScalar(key) && key.value === name);
    for (const { key } of added)
      if (pairOf(key) >= 0) throw new Refusal("elsewhere");

    const gone = removed.map((key) => {
      const index = pairOf(key);
      if (index < 0) throw new Refusal("elsewhere");
      return index;
    });
    if (node.flow) {
      const items = added.map(({ key, value }) => ({
        index: node.items.length,
        text: `${scalarInFlow(key)}: ${flowText(value)}`,
      }));
      return [...edits, ...editsInFlow(node, gone, items)];
    }

    const all = units(node);
    if (gone.length === node.items.length)
      return added.length
        ? replace(
            part,
            Object.fromEntries(added.map(({ key, value }) => [key, value])),
          )
        : replaceWhole(part, "{}");
    edits.push(...drop(node, gone));

    const indent = " ".repeat(columnOf(all[0]));
    const indexes = new Map<string, number>();
    for (const { key, value, after, piece = pieceFor(value) } of added) {
      let index = after === undefined ? -1 : pairOf(after);
      // The one before it can be new as well.
      if (index < 0) index = indexes.get(after ?? "") ?? all.length - 1;
      indexes.set(key, index);
      const lines = fieldLines(key, piece, listIndent);
      const { end } = all[index];
      edits.push({ start: end, end, text: linesText(lines, indent) });
    }
    return edits;
  }

  const columnOf = (unit: Unit) => unit.content - lineStart(text, unit.content);

  function drop(node: YAMLMap, gone: number[]) {
    const all = units(node);
    for (const index of gone) dropped.push(all[index]);
    return dropFields(text, all, gone);
  }

  // The title of a section, once its heading is a card like any other.
  function dropTitle(node: YAMLMap, item: Part): Edit[] {
    if (item.node || !item.at || !("pair" in item.at)) return [];
    return drop(node, [node.items.indexOf(item.at.pair)]);
  }

  function listEdits(
    part: Part,
    { entries, removed }: Extract<Plan, { kind: "list" }>,
  ): Edit[] {
    const node = part.node;
    const edits = removed.flatMap((item) => {
      if (item.node || !item.at || !("map" in item.at)) return [];
      return dropTitle(item.at.map, item);
    });
    for (const entry of entries)
      if (entry.kind === "stays") {
        if (!entry.part.node && entry.plan.kind !== "same")
          throw new Refusal("unsafe");
        edits.push(...editsFor(entry.part, entry.plan));
      }
    const gone = removed.flatMap((item) =>
      item.node && item.at && "index" in item.at ? [item.at.index] : [],
    );
    const isNew = entries.some(({ kind }) => kind !== "stays");
    if (!gone.length && !isNew) return edits;
    if (!isSeq(node) || !node.items.length)
      return [...edits, ...replace(part, [], listOf(entries))];
    if (node.flow)
      return [...edits, ...editsInFlow(node, gone, itemsInFlow(entries))];

    const all = units(node);
    const staysHere = all.some((_, index) => !gone.includes(index));
    if (!staysHere && !isNew) return [...edits, ...replaceWhole(part, "[]")];
    const rows = entries.flatMap((entry): Row[] => {
      if (entry.kind !== "stays") return [{ piece: pieceIn(entry) }];
      const { at } = entry.part;
      return at && "index" in at ? [{ index: at.index }] : [];
    });
    return [...edits, ...itemEdits(text, all, gone, rows)];
  }

  // What is new in a list between brackets, and in front of which one it goes.
  function itemsInFlow(entries: Entry[]) {
    const items: { index: number; text: string }[] = [];
    let index = 0;
    for (const entry of entries) {
      if (entry.kind === "stays") {
        const { at } = entry.part;
        if (at && "index" in at) index = at.index + 1;
        continue;
      }
      const piece =
        entry.kind === "moves" ? pieceIn(entry) : sourceFor(entry.value);
      if (piece?.comments.length) throw new Refusal("unsafe");
      const isOneLine = piece && !piece.block && piece.lines.length === 1;
      const text = isOneLine ? piece.lines[0] : flowText(entry.value);
      items.push({ index, text });
    }
    return items;
  }

  function editsInFlow(
    node: YAMLSeq | YAMLMap,
    gone: number[],
    added: { index: number; text: string }[],
  ) {
    const [start, end] = node.range!;
    if (hasNote(start + 1, end - 1)) throw new Refusal("unsafe");
    return flowEdits(text, node, flowPlaces(node), gone, added);
  }

  const { plan, gone, anyNew, guesses } = planChange(shown.root, next, behind);
  const edits = joined(editsFor(shown.root, plan));
  for (const part of gone) if (part.node) dropped.push(placeOf(part));
  guessed.push(...guesses.map(placeOf));
  // Next to something new, what went can be the old version of it. Then the
  // card is still there, and so has to be what it had.
  return { edits, gone: anyNew ? [] : dropped, replaced, guessed };
}
