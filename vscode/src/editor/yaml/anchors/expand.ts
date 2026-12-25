import {
  type Alias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  type Node,
  type Pair,
  visit,
} from "yaml";

import { lineStart } from "../lines.ts";
import { rewrites } from "../rewrite/plan.ts";
import { column, type Edit } from "../spans.ts";
import { applyEdits } from "../spans.ts";
import {
  aliasTargets,
  contentLines,
  hasAnchors,
  isMerge,
  mergedPairs,
  mergeSources,
  nameOf,
  orGiveUp,
  type Place,
  read,
  resolved,
  sourceOf,
  withoutAnchors,
} from "./content.ts";

type Doc = ReturnType<typeof read>;
type Found = {
  alias: Alias;
  // The key or list item it is the value of.
  pair?: Pair;
  isKey: boolean;
  // The merge it is part of, and the mapping that takes it in.
  merge?: { pair: Pair; map: Node };
  inFlow: boolean;
};

// Enough for any configuration, and it stops aliases that multiply.
const mostAliases = 500;
const longest = 500_000;

// Write out the alias at the cursor. Its anchor and other aliases stay.
export function expandAlias(text: string, offset: number, place: Place) {
  const doc = read(text);
  const found = aliasAt(doc, offset);
  if (!found) return;
  const before = resolved(text, place, doc);
  if (before === undefined) return;

  const name = found.alias.source;
  const changed = writeOut(text, doc, found, place, withoutAnchors);
  if (changed === undefined || resolved(changed, place) !== before) return;
  return { name, text: changed };
}

// Write out every alias of a draft and take the anchors away.
export function expandAll(text: string) {
  let doc = read(text);
  if (!hasAnchors(doc)) return;
  const before = resolved(text, "draft", doc);
  if (before === undefined) return;

  let result = text;
  for (let count = 0; ; count++) {
    // What an alias refers to comes before it, so that is complete by then.
    const found = aliasAt(doc);
    if (!found) break;
    const next = writeOut(result, doc, found, "draft");
    if (next === undefined || count === mostAliases || next.length > longest)
      return;
    result = next;
    doc = read(result);
  }
  result = withoutAnchors(result);
  return resolved(result, "draft") === before ? result : undefined;
}

// The alias at an offset, or the first one.
function aliasAt(doc: Doc, offset?: number) {
  let found: Found | undefined;
  visit(doc, {
    Alias(key, alias, path) {
      const [start, end] = alias.range!;
      if (offset !== undefined && (offset < start || offset > end)) return;
      const parent = path.at(-1);
      // Only a list of mappings may be between a merge and its alias.
      const mergeAt = [path.length - 1, path.length - 2].find((at) => {
        const node = path[at];
        return isPair(node) && isMerge(node.key) && key !== "key";
      });
      const merge = mergeAt === undefined ? undefined : (path[mergeAt] as Pair);
      found = {
        alias,
        pair: isPair(parent) ? parent : undefined,
        isKey: key === "key",
        merge: merge && { pair: merge, map: path[mergeAt! - 1] as Node },
        inFlow: path.some(
          (node) => isCollection(node) && node.flow && node !== merge?.value,
        ),
      };
      return visit.BREAK;
    },
  });
  return found;
}

function writeOut(
  text: string,
  doc: Doc,
  found: Found,
  place: Place,
  clean = (content: string) => content,
): string | undefined {
  const edit = found.merge
    ? orGiveUp(() => mergeEdit(text, doc, found, place, clean))
    : aliasEdit(text, doc, found, clean);
  if (edit) return applyEdits(text, [edit]);
  if (!found.inFlow) return;

  // Lines do not fit between brackets. Without them, they do.
  const at = found.alias.range![0];
  const lines = rewrites(text, at, at).find(({ form }) => form === "lines");
  if (!lines) return;
  const opened = applyEdits(text, [lines]);
  const nth = aliasCount(doc, at);
  // The nodes have to be from this text, also after brackets went away.
  const next = read(opened);
  const moved = nthAlias(next, nth);
  return moved && writeOut(opened, next, moved, place, clean);
}

function aliasCount(doc: Doc, before: number) {
  let count = 0;
  visit(doc, {
    Alias(_, { range }) {
      if (range![0] < before) count++;
    },
  });
  return count;
}

function nthAlias(doc: Doc, nth: number) {
  let offset: number | undefined;
  visit(doc, {
    Alias(_, { range }) {
      if (nth-- === 0) offset = range![0];
    },
  });
  return offset === undefined ? undefined : aliasAt(doc, offset);
}

function aliasEdit(
  text: string,
  doc: Doc,
  { alias, pair, isKey, inFlow }: Found,
  clean: (content: string) => string,
): Edit | undefined {
  const target = aliasTargets(doc)(alias);
  if (!target?.range) return;
  const [start, end] = alias.range!;
  const tag = (target as { tag?: string }).tag;
  // A tag is in front of its value, and goes along.
  const prefix = tag?.startsWith("!") ? tag + " " : "";
  if (tag && !prefix) return;

  const lines = contentLines(text, target);
  if (!lines) return;
  const content = clean(lines.join("\n")).split("\n");
  if (content.length === 1 && !startsRow(target))
    return { start, end, text: prefix + content[0] };
  // Text over several lines still fits between brackets, in quotes.
  if (isScalar(target) && (isKey || inFlow))
    return { start, end, text: prefix + JSON.stringify(target.value) };
  if (isKey || inFlow) return;

  const { comment, last } = commentBehind(text, end);
  if (pair) {
    const key = (pair.key as Node).range!;
    const margin = "\n" + " ".repeat(column(text, key[0]) + 2);
    if (!startsRow(target))
      return block(start, last, prefix, content, comment, margin.slice(0, -2));
    // Below the key, instead of behind it.
    const colon = text.indexOf(":", key[1]) + 1;
    return {
      start: colon,
      end: last,
      text:
        (prefix && " " + prefix.trim()) +
        comment +
        margin +
        content.join(margin),
    };
  }

  const margin = "\n" + " ".repeat(column(text, start));
  if (!startsRow(target))
    return block(start, last, prefix, content, comment, margin.slice(0, -2));
  const lead = (prefix + comment.trim()).trim();
  return {
    start,
    end: last,
    text: (lead && lead + margin) + content.join(margin),
  };
}

// Text over several lines: a comment has to stay behind | or >.
function block(
  start: number,
  end: number,
  prefix: string,
  [first, ...rest]: string[],
  comment: string,
  margin: string,
): Edit {
  const header = prefix + first + comment;
  return { start, end, text: [header, ...rest].join(margin) };
}

// These begin a line of their own, where brackets and text can go anywhere.
function startsRow(node: Node) {
  return isCollection(node) && !node.flow;
}

function mergeEdit(
  text: string,
  doc: Doc,
  { merge }: Found,
  place: Place,
  clean: (content: string) => string,
): Edit | undefined {
  const { pair, map } = merge!;
  if (!isMap(map) || map.flow) return;
  const pairsOf = mergedPairs(doc, place);
  const own = new Set(map.items.map(({ key }) => nameOf(key, place)));
  const added = new Map<string, string[]>();
  for (const source of mergeSources(aliasTargets(doc), pair.value))
    for (const [name, inner] of pairsOf(source)) {
      if (own.has(name) || added.has(name)) continue;
      const lines = pairLines(text, inner);
      if (!lines) return;
      added.set(name, lines);
    }

  const start = (pair.key as Node).range![0];
  const value = pair.value as Node;
  const end = value.range![0] + sourceOf(text, value).length;
  const { comment, last } = commentBehind(text, end);
  const margin = "\n" + " ".repeat(column(text, start));
  const lines = clean([...added.values()].flat().join("\n")).split("\n");
  if (added.size)
    return {
      start,
      end: last,
      text: [...(comment ? [comment.trim()] : []), ...lines].join(margin),
    };

  // Every key is there already. The next key moves up, or the line goes.
  const next = map.items[map.items.indexOf(pair) + 1];
  if (next) {
    const nextKey = (next.key as Node).range![0];
    if (text.slice(last, nextKey).trim()) return;
    const kept = comment && comment.trim() + margin;
    return { start, end: nextKey, text: kept };
  }
  const lineOffset = lineStart(text, start);
  const newline = text.indexOf("\n", last);
  if (comment || text.slice(lineOffset, start).trim() || newline < 0) return;
  return { start: lineOffset, end: newline + 1, text: "" };
}

// A key and its value, as if they started at the first column.
function pairLines(
  text: string,
  { key, value }: { key: Node; value: unknown },
) {
  const [start, end] = key.range!;
  const node = value as Node | null;
  const last = node?.range
    ? node.range[0] + sourceOf(text, node).length
    : undefined;
  const flat = last === undefined || last < end;
  const source = flat
    ? text.slice(start, end).trimEnd() + ":"
    : text.slice(start, last);
  // Between brackets, a key in quotes needs no space behind its colon.
  const spaced =
    !flat && !isScalar(key)
      ? source
      : source.replace(/^("[^"]*"|'[^']*'):(?=\S)/, "$1: ");
  const own = column(text, start);
  return spaced
    .split(/\r?\n/)
    .map((line, index) =>
      index ? line.slice(Math.min(own, /^ */.exec(line)![0].length)) : line,
    );
}

function commentBehind(text: string, end: number) {
  const comment = /^[ \t]+#[^\r\n]*/.exec(text.slice(end))?.[0] ?? "";
  return { comment, last: end + comment.length };
}
