import {
  Document,
  isMap,
  isNode,
  isScalar,
  isSeq,
  Scalar,
  visit,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { mapping } from "../../../protocol/values.ts";
import { documentText } from "../../yaml/write.ts";
import { checkChange, commentsIn, type Range } from "./check.ts";
import { canonical, planChange, type Entry, type Plan } from "./plan.ts";
import { Refusal } from "./refusal.ts";
import { nameOf, type Part, type Shown } from "./shown.ts";

export type Edit = { start: number; end: number; text: string };

// An item of a list, or a field of a mapping, with the lines that belong to
// it. The comments right above it are its own. A blank line and what is above
// that are not.
type Unit = {
  // Where the blank lines and loose comments before it start.
  lead: number;
  start: number;
  // Where the text itself starts, after the dash or at the name.
  content: number;
  // After its last line.
  end: number;
};

// A field that was not there, with its lines when those are known.
type Added = { key: string; value: unknown; after?: string; piece?: Piece };

// A piece of YAML without the indentation of where it was.
type Piece = {
  comments: string[];
  lines: string[];
  // Goes below the name of a field, and not behind it.
  block: boolean;
  isList: boolean;
};

export type TextChange = {
  edits: Edit[];
  // What went on purpose, and the values that somebody replaced.
  gone: Range[];
  replaced: Range[];
  // What looked the same as something that went or was copied. With other text
  // in one of those by now, it could be about the wrong one.
  guessed: Range[];
};

// A dashboard as it was before. A card that comes back gets its own YAML back.
export type Older = {
  text: string;
  // Of everything that moves around as a whole. Reading the YAML again takes
  // long, so that is only for a version that has what came back.
  names: ReadonlySet<string>;
  again: () => Shown;
};

// Every view, section, card and badge.
function* wholesIn(part: Part): Generator<Part> {
  if (part.whole && part.node && mapping(part.value)) yield part;
  for (const item of part.items ?? []) yield* wholesIn(item);
  for (const field of part.fields?.values() ?? []) yield* wholesIn(field);
}

export const namesIn = ({ root }: Shown): ReadonlySet<string> =>
  new Set([...wholesIn(root)].map(({ value }) => nameOf(canonical(value))));

const step = 2;

// Home Assistant does not take these in a text, or makes something else of
// them. Behind a backslash they are fine.
const unwritable =
  /[\0-\x08\v\f\r\x0e-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]|\p{Surrogate}/u;

function escaped(value: string) {
  const code = (sign: string) =>
    `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`;
  return JSON.stringify(value).replace(new RegExp(unwritable, "gu"), code);
}

const lineStart = (text: string, offset: number) =>
  text.lastIndexOf("\n", offset - 1) + 1;

function lineAfter(text: string, offset: number) {
  const end = text.indexOf("\n", offset);
  return end === -1 ? text.length : end + 1;
}

const hasComment = (text: string) => /(?:^|\s)#/.test(text);

const indented = (lines: string[], indent: string) =>
  lines.map((line) => (line ? indent + line : line));

export function applyEdits(text: string, edits: readonly Edit[]) {
  let result = "";
  let at = 0;
  for (const edit of edits) {
    result += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return result + text.slice(at);
}

// In order, and what touches becomes one.
function joined(edits: Edit[]) {
  const result: Edit[] = [];
  for (const edit of [...edits].sort(
    (one, other) => one.start - other.start || one.end - other.end,
  )) {
    const last = result.at(-1);
    if (last && edit.start < last.end) throw new Refusal("unsafe");
    if (last && edit.start === last.end) {
      last.end = edit.end;
      last.text += edit.text;
    } else result.push({ ...edit });
  }
  return result;
}

// Writes the YAML for a dashboard, from a text that ends with a line break and
// only has the short kind of those.
function writer(
  text: string,
  shown: Shown,
  // Somebody deleted it, and now it is back. Its own text says more than what
  // the page has of it.
  sourceBefore: (value: unknown) => Piece | undefined,
) {
  const dropped: Range[] = [];
  const replaced: Range[] = [];
  const guessed: Range[] = [];
  const unitsOf = new Map<Node, Unit[]>();
  // By what they say, to use the text of one for a copy of it or for one that
  // ends up in something new.
  const written = new Map<string, Part[]>();
  for (const part of wholesIn(shown.root)) {
    const name = canonical(part.value);
    written.set(name, [...(written.get(name) ?? []), part]);
  }
  const comments = commentsIn(text);
  const listIndent = findListIndent(shown.root.node);

  function sourceFor(value: unknown): Piece | undefined {
    if (!mapping(value)) return;
    const parts = written.get(canonical(value));
    if (!parts) return;
    const meanings = parts.map((part) => shown.meaning(part.node!));
    if (new Set(meanings).size > 1) throw new Refusal("alike");
    guessed.push(...parts.map(placeOf));
    return pieceOf(parts[0], { kind: "same" });
  }

  // With the comments above it, for one with lines of its own.
  function placeOf({ at, node }: Part): Range {
    if (at && "list" in at && !at.list.flow) return units(at.list)[at.index];
    if (!node?.range) throw new Refusal("unsafe");
    return { start: node.range[0], end: node.range[1] };
  }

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

  // The lines of a file say how deep a list goes below its name.
  function findListIndent(node: unknown): number {
    let found: number | undefined;
    function look(value: unknown) {
      if (found !== undefined) return;
      if (isSeq(value)) return value.items.forEach(look);
      if (!isMap(value) || value.flow) return;
      for (const { key, value: child } of value.items) {
        if (isSeq(child) && !child.flow && isScalar(key) && key.range) {
          const token = child.srcToken;
          if (token?.type === "block-seq")
            found =
              token.indent - (key.range[0] - lineStart(text, key.range[0]));
          return;
        }
        look(child);
      }
    }
    look(node);
    return found === undefined || found < 0 ? step : found;
  }

  function units(node: YAMLSeq | YAMLMap): Unit[] {
    const before = unitsOf.get(node);
    if (before) return before;

    const result: Unit[] = [];
    let previous = lineStart(text, node.range![0]);
    for (const [index, item] of node.items.entries()) {
      const unit = isSeq(node)
        ? itemPlace(node, index)
        : fieldPlace(item as Pair);
      const line = lineStart(text, unit.head);
      const indent = " ".repeat(unit.head - line);
      const ownLine = text.slice(line, unit.head) === indent;
      // Only the first one can share its line, with the dash of a list.
      if (!ownLine && index) throw new Refusal("unsafe");

      let start = ownLine ? line : unit.head;
      // For the first one, the list itself starts at the dash. What is above
      // that belongs to it as well.
      const from = index || !ownLine ? previous : openedAt(line);
      while (ownLine && start > from) {
        const above = lineStart(text, start - 1);
        if (above < from || !text.startsWith(indent + "#", above)) break;
        start = above;
      }

      let end = lineAfter(text, trimmedEnd(unit.content, unit.last));
      while (end < text.length) {
        const rest = text.slice(end, lineAfter(text, end));
        if (!rest.startsWith(indent + " ") || !/^ +#/.test(rest)) break;
        end = lineAfter(text, end);
      }
      result.push({
        lead: ownLine ? Math.min(from, start) : start,
        start,
        content: unit.content,
        end,
      });
      previous = end;
    }
    unitsOf.set(node, result);
    return result;
  }

  // Blank lines and comments between the name of a list and its first item.
  function openedAt(line: number) {
    let start = line;
    while (start > 0) {
      const above = lineStart(text, start - 1);
      if (!/^\s*(?:#|$)/.test(text.slice(above, start - 1))) break;
      start = above;
    }
    return start;
  }

  function trimmedEnd(start: number, end: number) {
    while (end > start && /\s/.test(text[end - 1])) end--;
    return end;
  }

  function itemPlace(node: YAMLSeq, index: number) {
    const token =
      node.srcToken?.type === "block-seq"
        ? node.srcToken.items[index]?.start.find(
            ({ type }) => type === "seq-item-ind",
          )
        : undefined;
    const item = node.items[index];
    if (!token || !isNode(item) || !item.range) throw new Refusal("unsafe");
    // An anchor or tag comes before the range of its node.
    let content = token.offset + 1;
    while (text[content] === " ") content++;
    return {
      head: token.offset,
      content,
      last: Math.max(content, item.range[1]),
    };
  }

  // Between brackets. An anchor or tag is not part of the range of its node.
  function flowStart(list: YAMLSeq, index: number) {
    const token = list.srcToken;
    const item =
      token?.type === "flow-collection" ? token.items[index] : undefined;
    const node = list.items[index];
    if (!item || !isNode(node) || !node.range) throw new Refusal("unsafe");
    const first = item.start.find(
      ({ type }) => type === "tag" || type === "anchor",
    );
    return first?.offset ?? node.range[0];
  }

  function fieldPlace({ key, value }: Pair) {
    if (!isScalar(key) || !key.range) throw new Refusal("unsafe");
    const head = key.range[0];
    return {
      head,
      content: head,
      last: Math.max(
        key.range[1],
        isNode(value) && value.range ? value.range[1] : 0,
      ),
    };
  }

  // After the colon of a field.
  function valueStart(map: YAMLMap, pair: Pair) {
    const token = map.srcToken;
    if (token && "items" in token)
      for (const item of token.items) {
        if (!("key" in item) || !item.key || !("offset" in item.key)) continue;
        if (!isScalar(pair.key) || item.key.offset !== pair.key.range?.[0])
          continue;
        const colon = item.sep?.find(({ type }) => type === "map-value-ind");
        if (colon) return colon.offset + 1;
      }
    throw new Refusal("unsafe");
  }

  function flowText(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(flowText).join(", ")}]`;
    if (mapping(value))
      return `{${Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .map(([key, child]) => `${scalarInFlow(key)}: ${flowText(child)}`)
        .join(", ")}}`;
    return scalarInFlow(value);
  }

  function scalarInFlow(value: unknown, before?: unknown) {
    if (typeof value === "string" && unwritable.test(value))
      return escaped(value);
    const document = new Document([value]);
    if (isSeq(document.contents)) {
      document.contents.flow = true;
      const item = document.contents.items[0];
      if (isScalar(item) && isScalar(before) && isQuoted(before))
        item.type = before.type;
    }
    return documentText(document, { lineWidth: 0 })
      .trim()
      .slice(1, -1)
      .trim()
      .replace(/,$/, "");
  }

  const isQuoted = ({ type }: Scalar) => !!type?.startsWith("QUOTE_");

  // The lines of a value after its name. The first one goes behind the colon.
  function scalarLines(value: unknown, before?: unknown): string[] {
    if (typeof value === "string" && unwritable.test(value))
      return [escaped(value)];
    const document = new Document({ k: value });
    const field = isMap(document.contents) && document.contents.items[0];
    if (field && typeof value === "string") {
      const scalar = new Scalar(value);
      // Quotes stay the quotes somebody uses, and a block stays a block.
      if (isScalar(before) && before.type !== "PLAIN" && before.type)
        scalar.type = before.type;
      field.value = scalar;
    }
    const lines = documentText(document, { lineWidth: 0 })
      .replace(/\n$/, "")
      .split("\n");
    return [lines[0].replace(/^k: ?/, ""), ...lines.slice(1)];
  }

  // The text of a part as it is, with its own changes in it.
  function pieceOf(part: Part, plan: Plan): Piece {
    const { at, node } = part;
    if (!at || !node?.range) throw new Refusal("unsafe");

    const inFlow = "list" in at ? at.list.flow : at.map.flow;
    let comments: string[] = [];
    let start: number;
    let end: number;
    if ("list" in at && !inFlow) {
      const unit = units(at.list)[at.index];
      const line = lineStart(text, unit.content);
      const indent = unit.content - line;
      const dash = text.slice(line).search(/\S/);
      comments = text
        .slice(unit.start, line)
        .split("\n")
        .slice(0, -1)
        .map((row) => row.slice(dash));
      start = unit.content;
      end = unit.end - 1;
      return cut(start, end, indent, comments);
    }
    if (!("list" in at)) throw new Refusal("unsafe");
    start = flowStart(at.list, at.index);
    end = trimmedEnd(start, node.range[1]);
    return cut(start, end, start - lineStart(text, start), comments);

    function cut(
      from: number,
      to: number,
      indent: number,
      own: string[],
    ): Piece {
      const edits =
        plan.kind === "same"
          ? []
          : joined(editsFor(part, plan)).map((edit) => ({
              start: edit.start - from,
              end: edit.end - from,
              text: edit.text,
            }));
      // Its last line can have an edit that includes the end of that line.
      const slice = text.slice(from, to) + "\n";
      if (edits.some((edit) => edit.start < 0 || edit.end > slice.length))
        throw new Refusal("unsafe");
      const lines = applyEdits(slice, edits)
        .replace(/\n$/, "")
        .split("\n")
        .map((line, index) => {
          if (!index || !line.trim()) return index ? "" : line;
          const spaces = line.search(/\S/);
          if (spaces < indent && line[spaces] !== "#")
            throw new Refusal("unsafe");
          return line.slice(Math.min(indent, spaces));
        });
      const block = !!(isMap(node) || isSeq(node)) && !node.flow;
      return { comments: own, lines, block, isList: isSeq(node) };
    }
  }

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
      lines: fields.flatMap(([key, child]) => fieldLines(key, pieceFor(child))),
      block: true,
      isList: false,
    };
  }

  function itemLines(piece: Piece, gap: number) {
    // The lines of a text over more lines count from the dash, the lines of a
    // mapping or a list from what comes after it.
    const indent = " ".repeat(piece.block ? 1 + gap : 0);
    const [first, ...rest] = piece.lines;
    return [
      ...piece.comments,
      "-" + " ".repeat(gap) + first,
      ...indented(rest, indent),
    ];
  }

  function fieldLines(key: string, piece: Piece) {
    const name = scalarLines(key)[0];
    if (!piece.block) {
      const [first, ...rest] = piece.lines;
      return [...piece.comments, `${name}: ${first}`, ...rest];
    }
    const indent = " ".repeat(piece.isList ? listIndent : step);
    return [
      `${name}:`,
      ...indented([...piece.comments, ...piece.lines], indent),
    ];
  }

  const linesText = (lines: string[], indent: string) =>
    indented(lines, indent)
      .map((line) => line + "\n")
      .join("");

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

    const nested = isMap(node) || isSeq(node);
    const range = node?.range;
    const inFlow = "list" in at ? at.list.flow : at.map.flow;
    if (inFlow) {
      if (!range) throw new Refusal("unsafe");
      const [start, end] = range;
      replaced.push({ start, end });
      const isPlain = !Array.isArray(value) && !mapping(value);
      const inside = isPlain ? scalarInFlow(value, node) : flowText(value);
      return [{ start, end, text: inside }];
    }

    // A block of text ends with its line break, which stays.
    const blockText = isScalar(node) && node.type?.startsWith("BLOCK_");
    const piece =
      instead ??
      (nested || Array.isArray(value) || mapping(value)
        ? pieceFor(value)
        : { ...pieceFor(null), lines: scalarLines(value, node) });
    if (blockText) {
      // What somebody wrote behind the sign for more lines stays there.
      const header = comments.find(
        ({ at }) => at >= range![0] && at < lineAfter(text, range![0]),
      );
      if (header) piece.lines[0] += ` ${header.what}`;
    }

    if ("list" in at) {
      const unit = units(at.list)[at.index];
      const line = lineStart(text, unit.content);
      const dash = text.slice(line).search(/\S/);
      const gap = unit.content - line - dash - 1;
      const start = range?.[0] ?? unit.content;
      const end = trimmedEnd(start, range?.[1] ?? unit.content);
      refuseComments(start, end, nested);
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

    const colon = valueStart(at.map, at.pair);
    const head = isScalar(at.pair.key) ? at.pair.key.range![0] : 0;
    const indent = " ".repeat(head - lineStart(text, head));
    const start = range?.[0] ?? colon;
    const end = trimmedEnd(colon, Math.max(colon, range?.[1] ?? colon));
    refuseComments(start, end, nested);
    replaced.push({ start, end });
    const lines = fieldLines("k", piece);
    const last = endWithTail(lines, end);
    const after = indented(lines, indent)
      .join("\n")
      .slice(indent.length + 2);
    if (!nested && !blockText && !piece.block && start > colon && end > start)
      return [{ start, end: last, text: after.trimStart() }];
    if (hasNote(colon, start)) throw new Refusal("unsafe");
    return [{ start: colon, end: last, text: after }];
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

  const hasNote = (start: number, end: number) =>
    comments.some(({ at }) => at >= start && at < end);

  function refuseComments(start: number, end: number, nested: boolean) {
    if (nested && hasNote(start, end)) throw new Refusal("unsafe");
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
    if (node.flow) return [...edits, ...flowEdits(node, gone, added)];

    const all = units(node);
    // Nothing left: there is no way to write that but with braces.
    if (gone.length === node.items.length)
      return added.length
        ? replace(
            part,
            Object.fromEntries(added.map(({ key, value }) => [key, value])),
          )
        : replaceWhole(part, "{}");
    edits.push(...dropFields(node, gone));

    const indent = " ".repeat(columnOf(all[0]));
    const places = new Map<string, number>();
    for (const { key, value, after, piece = pieceFor(value) } of added) {
      let index = after === undefined ? -1 : pairOf(after);
      // The one before it can be new as well.
      if (index < 0) index = places.get(after ?? "") ?? all.length - 1;
      places.set(key, index);
      const lines = fieldLines(key, piece);
      const { end } = all[index];
      edits.push({ start: end, end, text: linesText(lines, indent) });
    }
    return edits;
  }

  // The lines for a list that was not there yet, or empty.
  function listOf(entries: Entry[]): Piece {
    const lines = entries.flatMap((entry) =>
      // What Spook made up is not in the YAML.
      entry.kind === "stays" ? [] : itemLines(pieceIn(entry), 1),
    );
    if (!lines.length) return pieceFor([]);
    return { comments: [], lines, block: true, isList: true };
  }

  const pieceIn = (entry: Exclude<Entry, { kind: "stays" }>) =>
    entry.kind === "moves"
      ? pieceOf(entry.part, entry.plan)
      : pieceFor(entry.value);

  const columnOf = (unit: Unit) => unit.content - lineStart(text, unit.content);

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

  function dropFields(node: YAMLMap, gone: number[]): Edit[] {
    const all = units(node);
    for (const index of gone) dropped.push(all[index]);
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
        { start: trimmedEnd(line, first), end: end - 1, text: "" },
        ...rest,
      ];
    return [{ start: first, end: content, text: "" }, ...rest];
  }

  // The title of a section, once its heading is a card like any other.
  function dropTitle(node: YAMLMap, item: Part): Edit[] {
    if (item.node || !item.at || !("pair" in item.at)) return [];
    return dropFields(node, [node.items.indexOf(item.at.pair)]);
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
    if (node.flow) return [...edits, ...flowEdits(node, gone, entries)];

    const all = units(node);
    const staysHere = all.some((_, index) => !gone.includes(index));
    if (!staysHere && !isNew) return [...edits, ...replaceWhole(part, "[]")];
    return [...edits, ...blockEdits(all, gone, entries)];
  }

  function blockEdits(all: Unit[], gone: number[], entries: Entry[]): Edit[] {
    const lead = (unit: Unit) => text.slice(unit.lead, unit.start);
    // Somebody who keeps a blank line between cards gets one here as well.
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
    for (const entry of entries) {
      if (entry.kind === "stays") {
        if (!entry.part.at || !("index" in entry.part.at)) continue;
        const { index } = entry.part.at;
        const unit = all[index];
        const hadAny = before || waiting.length > 0;
        put(index ? unit.lead : unit.start, false, !index);
        // The first one of a list has no blank line above it.
        if (!hadAny && index && lead(unit) && !hasComment(lead(unit)))
          edits.push({ start: unit.lead, end: unit.start, text: "" });
        before = true;
        continue;
      }
      waiting.push(linesText(itemLines(pieceIn(entry), gap), indent));
    }
    put(all.at(-1)!.end, true, false);
    return edits;
  }

  // A list or mapping between brackets, with commas.
  function flowEdits(
    node: YAMLSeq | YAMLMap,
    gone: number[],
    added: Entry[] | Added[],
  ): Edit[] {
    const places = node.items.map((item, index) => {
      if (isSeq(node) && isNode(item))
        return { start: flowStart(node, index), end: item.range![1] };
      const { head, last } = fieldPlace(item as Pair);
      return { start: head, end: last };
    });
    const texts: { index: number; text: string }[] = [];
    let index = 0;
    for (const entry of added) {
      if ("key" in entry) {
        texts.push({
          index: places.length,
          text: `${scalarInFlow(entry.key)}: ${flowText(entry.value)}`,
        });
      } else if (entry.kind === "stays") {
        if (entry.part.at && "index" in entry.part.at)
          index = entry.part.at.index + 1;
      } else {
        const piece =
          entry.kind === "moves"
            ? pieceOf(entry.part, entry.plan)
            : sourceFor(entry.value);
        if (piece?.comments.length) throw new Refusal("unsafe");
        texts.push({
          index,
          text:
            piece && !piece.block && piece.lines.length === 1
              ? piece.lines[0]
              : flowText(entry.value),
        });
      }
    }

    const [open, close] = [node.range![0] + 1, node.range![1] - 1];
    const stays = places.filter((_, at) => !gone.includes(at));
    if (hasNote(open, close)) throw new Refusal("unsafe");
    if (!stays.length) {
      const inside = texts.map((item) => item.text).join(", ");
      const [start, end] = places.length
        ? [places[0].start, places.at(-1)!.end]
        : [open, close];
      return [{ start, end, text: inside }];
    }

    const edits: Edit[] = [];
    const lastStays = places.lastIndexOf(stays.at(-1)!);
    const between =
      places.length > 1 ? text.slice(places[0].end, places[1].start) : ", ";
    for (const at of gone)
      if (at < lastStays)
        edits.push({
          start: places[at].start,
          end: places[at + 1].start,
          text: "",
        });
    if (lastStays < places.length - 1)
      edits.push({
        start: places[lastStays].end,
        end: places.at(-1)!.end,
        text: "",
      });
    for (const { index: at, text: item } of texts)
      if (at > lastStays)
        edits.push({
          start: places[lastStays].end,
          end: places[lastStays].end,
          text: between + item,
        });
      else
        edits.push({
          start: places[at].start,
          end: places[at].start,
          text: item + between,
        });
    return edits;
  }

  function change(next: unknown): TextChange {
    const planned = planChange(shown.root, next, behind);
    const { plan, gone, anyNew, guesses } = planned;
    const edits = joined(editsFor(shown.root, plan));
    for (const part of gone) if (part.node) dropped.push(placeOf(part));
    guessed.push(...guesses.map(placeOf));
    // Next to something new, what went can be the old version of it. Then the
    // card is still there, and so has to be what it had.
    return { edits, gone: anyNew ? [] : dropped, replaced, guessed };
  }
  return { change, sourceFor };
}

// The text the way the rest works with it: with lines that end in one way, and
// all of them end. A text of more lines that ended there without a line break
// would get one from that. The sign in front of it then has to say it has none.
function wholeOf(text: string, read: (text: string) => Shown, known?: Shown) {
  const plain = text.replaceAll("\r\n", "\n");
  const own = (plain === text && known) || read(plain);
  if (plain.endsWith("\n")) return { plain, whole: plain, shown: own };

  const whole = plain + "\n";
  const shown = read(whole);
  const { doc, meaning } = own;
  if (meaning(doc.contents!) === shown.meaning(shown.doc.contents!))
    return { plain, whole, shown };

  let sign: Edit | undefined;
  visit(doc, {
    Scalar(_key, { srcToken }) {
      if (srcToken?.type !== "block-scalar") return;
      for (const token of srcToken.props)
        if (token.type === "block-scalar-header") {
          const { offset: start, source } = token;
          const text = `${source.replace("+", "")}-`;
          sign = { start, end: start + source.length, text };
        }
    },
  });
  const signed = applyEdits(whole, sign ? [sign] : []);
  return { plain, whole: signed, shown: read(signed), sign };
}

// The same edits for a text without a line break at its end. That stays so,
// unless a text in it needs the one it ends with.
function atEnd(edits: Edit[], length: number, needsBreak: boolean): Edit[] {
  const result = edits.map((edit) => ({ ...edit }));
  let last = result.at(-1);
  if (!last || last.end < length) {
    if (!needsBreak) return result;
    result.push((last = { start: length, end: length, text: "\n" }));
    return result;
  }
  // What starts after the end of the text needs the line break it lacked.
  if (last.start > length) last.text = "\n" + last.text;
  else if (last.end === length) last.text += "\n";
  last.start = Math.min(last.start, length);
  last.end = length;
  if (!needsBreak) last.text = last.text.replace(/\n$/, "");
  return result;
}

// The smallest edits that make this YAML say what came back from the page.
// Throws a Refusal when that cannot be done without losing something.
export function changeText(
  text: string,
  read: (text: string) => Shown,
  next: unknown,
  older: readonly Older[] = [],
): TextChange {
  const { plain, whole, shown, sign } = wholeOf(text, read);
  const writers = new Map<Older, ReturnType<typeof writer>>();
  function writerOf(old: Older) {
    let again = writers.get(old);
    if (!again) {
      const { whole, shown } = wholeOf(old.text, read, old.again());
      again = writer(whole, shown, () => undefined);
      writers.set(old, again);
    }
    return again;
  }
  function sourceBefore(value: unknown) {
    const name = nameOf(canonical(value));
    for (const old of older) {
      const piece = old.names.has(name) && writerOf(old).sourceFor(value);
      if (piece) return piece;
    }
  }
  const made = writer(whole, shown, sourceBefore).change(next);

  // Back to the text without that sign.
  const signEnd = sign ? sign.start + sign.text.length : 0;
  const longer = sign ? signEnd - sign.end : 0;
  const unsigned = <Place extends Range>(range: Place) => ({
    ...range,
    start: range.start - (range.start >= signEnd ? longer : 0),
    end: range.end - (range.end >= signEnd ? longer : 0),
  });
  const madeEdits = made.edits.map(unsigned);
  const isOver = ({ start, end }: Edit) =>
    !!sign && start <= sign.start && end >= sign.end;
  const withSign =
    sign && !madeEdits.some(isOver)
      ? [...madeEdits, sign].sort((one, other) => one.start - other.start)
      : madeEdits;

  // Every line break before a place takes one more character on Windows.
  const windows = plain.length < text.length;
  const breaks: number[] = [];
  if (windows)
    for (const { index } of text.matchAll(/\r\n/g)) breaks.push(index);
  function place(offset: number) {
    let [low, high] = [0, breaks.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle] - middle < offset) low = middle + 1;
      else high = middle;
    }
    return Math.min(offset + low, text.length);
  }
  const placed = <Place extends Range>(range: Place) => ({
    ...range,
    start: place(range.start),
    end: place(range.end),
  });
  const placedToo = (range: Range) => placed(unsigned(range));

  function finished(edits: Edit[]): TextChange {
    const change = {
      edits: edits.map((edit) => ({
        ...placed(edit),
        text: windows ? edit.text.replaceAll("\n", "\r\n") : edit.text,
      })),
      gone: made.gone.map(placedToo),
      replaced: made.replaced.map(placedToo),
      guessed: made.guessed.map(placedToo),
    };
    const after = applyEdits(text, change.edits);
    checkChange({ ...change, before: text, after, read, config: next });
    return change;
  }

  if (whole === plain) return finished(madeEdits);
  for (const edits of sign ? [madeEdits, withSign] : [madeEdits])
    try {
      return finished(atEnd(edits, plain.length, false));
    } catch {
      // The next one gives it what it needs.
    }
  return finished(atEnd(withSign, plain.length, true));
}
