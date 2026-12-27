import {
  isCollection,
  isMap,
  isScalar,
  isSeq,
  type Node,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

import { mapping } from "../../../protocol/values.ts";
import { lineStart } from "../../yaml/lines.ts";
import type { Edit, Span } from "../../yaml/spans.ts";
import type { commentsIn } from "./check.ts";
import {
  fieldLines,
  flowText,
  indented,
  itemLines,
  type Piece,
  scalarInFlow,
  scalarLines,
} from "./lines.ts";
import type { Part } from "./part-reader.ts";
import type { Pieces } from "./pieces.ts";
import {
  hasComment,
  lineAfter,
  type placesIn,
  rangeIn,
  trimmedEnd,
  valueStart,
} from "./places.ts";
import { Refusal } from "./refusal.ts";

type At = NonNullable<Part["at"]>;
type ItemAt = Extract<At, { list: YAMLSeq }>;
type FieldAt = Extract<At, { map: YAMLMap }>;

// A block of text ends with its line break, which stays.
const isBlockText = (node?: Node): node is Node =>
  isScalar(node) && !!node.type?.startsWith("BLOCK_");

// Writes another value in the place of one that is in the YAML.
export class Replacer {
  readonly replaced: Span[] = [];
  private readonly text: string;
  private readonly comments: ReturnType<typeof commentsIn>;
  private readonly units: ReturnType<typeof placesIn>["units"];
  private readonly pieces: Pieces;
  private readonly listIndent: number;

  constructor({
    text,
    comments,
    units,
    pieces,
    listIndent,
  }: {
    text: string;
    comments: ReturnType<typeof commentsIn>;
    units: ReturnType<typeof placesIn>["units"];
    pieces: Pieces;
    listIndent: number;
  }) {
    this.text = text;
    this.comments = comments;
    this.units = units;
    this.pieces = pieces;
    this.listIndent = listIndent;
  }

  hasNote(start: number, end: number) {
    return this.comments.some(({ at }) => at >= start && at < end);
  }

  // With the lines for it, when those are known already.
  replace({ at, node, fixed }: Part, value: unknown, known?: Piece): Edit[] {
    if (fixed) throw new Refusal("elsewhere");
    if (!at) throw new Refusal("unsafe");
    // A tag of YAML itself goes for the new value as well.
    if (isScalar(node) && node.tag)
      if (typeof value !== "string" || !node.tag.endsWith(":str"))
        throw new Refusal("unsafe");

    const inFlow = "list" in at ? at.list.flow : at.map.flow;
    const isPlain = !Array.isArray(value) && !mapping(value);
    if (inFlow) {
      if (!node?.range) throw new Refusal("unsafe");
      const [start, end] = node.range;
      this.replaced.push({ start, end });
      const inside = isPlain ? scalarInFlow(value, node) : flowText(value);
      return [{ start, end, text: inside }];
    }

    const piece = known ?? this.pieceFor(value, isPlain, node);
    if (isBlockText(node)) {
      // A comment behind the sign for more lines stays there.
      const [start] = rangeIn(node);
      const header = this.commentOnLine(start);
      if (header) piece.lines[0] += ` ${header.what}`;
    }
    return "list" in at
      ? this.replaceItem(at, node, piece)
      : this.replaceField(at, node, piece);
  }

  // Nothing is left in a list or mapping: there is no way to write that but
  // with brackets.
  empty({ at, node }: Part, brackets: "[]" | "{}"): Edit[] {
    if (!at || !node?.range || !(isMap(node) || isSeq(node)))
      throw new Refusal("unsafe");
    const all = this.units(node);
    if (all.some(({ lead, start }) => hasComment(this.text.slice(lead, start))))
      throw new Refusal("unsafe");
    const end = all[all.length - 1].end - 1;
    if ("list" in at) {
      const { content } = this.units(at.list)[at.index];
      return [{ start: content, end, text: brackets }];
    }
    const colon = valueStart(at.map, at.pair);
    // A comment behind the name of the list stays behind it.
    const line = this.text.indexOf("\n", colon);
    const behind = this.text.slice(colon, line);
    return [{ start: colon, end, text: ` ${brackets}${behind.trimEnd()}` }];
  }

  private pieceFor(value: unknown, isPlain: boolean, before?: Node): Piece {
    const piece = this.pieces.pieceFor(value);
    // A plain value keeps the quotes of the one before it.
    return isPlain && !isCollection(before)
      ? { ...piece, lines: scalarLines(value, before) }
      : piece;
  }

  private replaceItem(at: ItemAt, node: Node | undefined, piece: Piece) {
    const text = this.text;
    const nested = isCollection(node);
    const unit = this.units(at.list)[at.index];
    const line = lineStart(text, unit.content);
    const dash = text.slice(line).search(/\S/);
    const gap = unit.content - line - dash - 1;
    const start = node?.range?.[0] ?? unit.content;
    const end = trimmedEnd(text, start, node?.range?.[1] ?? unit.content);
    if (nested && this.hasNote(start, end)) throw new Refusal("unsafe");
    this.replaced.push({ start, end });

    const lines = itemLines({ ...piece, comments: [] }, gap);
    return [
      {
        start: nested ? unit.content : start,
        end: this.endWithTail(lines, end),
        text: indented(lines, " ".repeat(dash))
          .join("\n")
          .trimStart()
          .slice(1 + gap),
      },
    ];
  }

  private replaceField(at: FieldAt, node: Node | undefined, piece: Piece) {
    const text = this.text;
    const nested = isCollection(node);
    const colon = valueStart(at.map, at.pair);
    const head = isScalar(at.pair.key) ? rangeIn(at.pair.key)[0] : 0;
    const indent = " ".repeat(head - lineStart(text, head));
    const start = node?.range?.[0] ?? colon;
    const last = Math.max(colon, node?.range?.[1] ?? colon);
    const end = trimmedEnd(text, colon, last);
    if (nested && this.hasNote(start, end)) throw new Refusal("unsafe");
    this.replaced.push({ start, end });

    const lines = fieldLines("k", piece, this.listIndent);
    const until = this.endWithTail(lines, end);
    const after = indented(lines, indent)
      .join("\n")
      .slice(indent.length + 2);
    const isOnLine = !nested && !isBlockText(node) && !piece.block;
    if (isOnLine && start > colon && end > start)
      return [{ start, end: until, text: after.trimStart() }];
    if (this.hasNote(colon, start)) throw new Refusal("unsafe");
    return [{ start: colon, end: until, text: after }];
  }

  // A comment behind a value stays on that line when the value gets more of
  // them. Returns where the text ends that these lines take the place of.
  private endWithTail(lines: string[], end: number) {
    const tail = this.commentOnLine(end);
    if (!tail || lines.length < 2) return end;
    lines[0] += ` ${tail.what}`;
    return tail.at + tail.what.length;
  }

  // The first one from here to the end of the line.
  private commentOnLine(from: number) {
    const end = lineAfter(this.text, from);
    return this.comments.find(({ at }) => at >= from && at < end);
  }
}
