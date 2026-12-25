import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  Parser,
} from "yaml";

import type { Span } from "../../yaml/spans.ts";
import { same } from "./compare.ts";
import { Refusal } from "./refusal.ts";
import type { ShownDashboard } from "./shown.ts";

type InventoryItem = { what: string; at: number };

// The tags of Home Assistant, in case one ends up as plain text.
const lostTag = /^!(?:include(?:_dir_\w+)?|secret|env_var|input)(?:\s|$)/;

// The comments in a piece of YAML. What looks like one in a text is none.
export function commentsIn(text: string): InventoryItem[] {
  const found: InventoryItem[] = [];
  function look(token: unknown) {
    if (Array.isArray(token)) return token.forEach(look);
    if (!token || typeof token !== "object") return;
    const { type, source, offset } = token as Record<string, unknown>;
    if (type === "comment" && typeof source === "string")
      found.push({ what: source.trimEnd(), at: Number(offset) });
    else Object.values(token).forEach(look);
  }
  for (const token of new Parser().parse(text)) look(token);
  return found.sort((one, other) => one.at - other.at);
}

// Everything in the YAML that the page does not know of, or not as what it is.
function inventory(text: string, { doc, meaning }: ShownDashboard) {
  const comments = commentsIn(text);
  const tags: InventoryItem[] = [];
  const anchors: InventoryItem[] = [];
  const aliases: InventoryItem[] = [];
  // Text that only looks like a tag, and what Spook puts on the page itself.
  const odd: string[] = [];
  // What Home Assistant does not take. It wants every name once, and before
  // it is used.
  const wrong: string[] = [];

  const names = new Set<string>();
  function look(node: Node) {
    const at = node.range?.[0] ?? 0;
    if (isAlias(node)) {
      const { source } = node;
      if (names.has(source)) aliases.push({ what: meaning(node), at });
      else wrong.push(`*${source}`);
      return;
    }
    if ("anchor" in node && node.anchor) {
      const { anchor } = node;
      if (names.has(anchor)) wrong.push(`&${anchor}`);
      names.add(anchor);
      anchors.push({ what: anchor, at });
    }
    if (node.tag?.startsWith("!"))
      tags.push({
        what: isScalar(node) ? meaning(node) : node.tag,
        at,
      });

    if (isScalar(node)) {
      const { value } = node;
      if (typeof value !== "string" || node.tag?.startsWith("!")) return;
      if (lostTag.test(value) || value === "custom:spook-draft-part")
        odd.push(value);
    } else if (isSeq(node)) node.items.filter(isNode).forEach(look);
    else if (isMap(node))
      for (const { key, value } of node.items)
        for (const part of [key, value]) if (isNode(part)) look(part);
  }
  if (doc.contents) look(doc.contents);
  return { comments, tags, anchors, aliases, odd, wrong };
}

const isIn = (ranges: readonly Span[], at: number) =>
  ranges.some(({ start, end }) => at >= start && at < end);

function counted(all: readonly string[]) {
  const counts = new Map<string, number>();
  for (const what of all) counts.set(what, (counts.get(what) ?? 0) + 1);
  return counts;
}

// Whether there is at least as much of everything as there was.
function holds(all: readonly string[], wanted: readonly string[]) {
  const counts = counted(all);
  for (const [what, count] of counted(wanted))
    if ((counts.get(what) ?? 0) < count) return false;
  return true;
}

type ChangeToCheck = {
  before: string;
  after: string;
  read: (text: string) => ShownDashboard;
  // What the page asked for. Not known when the text is newer than the page.
  config?: unknown;
  // What went on purpose, with everything in it.
  gone: readonly Span[];
  // Values that the page replaced. A comment in there can go only when it is a
  // part of the value.
  replaced: readonly Span[];
};

// The last look at a change, at the very text that ends up in the document.
// Whatever went wrong before this, here it stops: no change is better than one
// that loses something.
export function checkChange(change: ChangeToCheck) {
  const { before, after, read, config, gone, replaced } = change;
  let shown: ShownDashboard;
  try {
    shown = read(after);
  } catch {
    throw new Refusal("unsafe");
  }
  const old = inventory(before, read(before));
  const now = inventory(after, shown);

  const left = (found: InventoryItem[], ...ranges: (readonly Span[])[]) =>
    found.filter(({ at }) => !isIn(ranges.flat(), at)).map(({ what }) => what);
  const all = (found: InventoryItem[]) => found.map(({ what }) => what);

  if (
    !holds(old.wrong, now.wrong) ||
    !holds(all(now.anchors), left(old.anchors, gone, replaced)) ||
    !holds(all(now.aliases), left(old.aliases, gone, replaced))
  )
    throw new Refusal("elsewhere");
  if (
    (config !== undefined && !same(shown.root.value, config)) ||
    !holds(all(now.tags), left(old.tags, gone, replaced)) ||
    !holds(old.odd, now.odd) ||
    !holds(all(now.comments), left(old.comments, gone))
  )
    throw new Refusal("unsafe");
}
