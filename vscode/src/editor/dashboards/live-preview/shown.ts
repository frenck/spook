import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type Document,
  type Node,
  type Pair,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { mapping } from "../../../protocol/values.ts";
import { homeReads } from "../../yaml/home-reads.ts";
import { originsIn, outsideTexts, type Found } from "./outside.ts";

// One value in the dashboard that the page gets, and the YAML it came from.
export type Part = {
  value: unknown;
  // Not there for what Spook made up, like the card for a section title.
  node?: Node;
  // Where the node sits: an item of a list, or a field of a mapping.
  at?: { list: YAMLSeq; index: number } | { map: YAMLMap; pair: Pair };
  items?: Part[];
  fields?: Map<string, Part>;
  // A view, section, card or badge. Those move around as a whole.
  whole?: boolean;
  // What it shows is written somewhere else, so it can move but not change.
  fixed?: boolean;
  // The options in the YAML that the page does not get.
  left?: Pair[];
};

export type Shown = {
  root: Part & { value: Record<string, unknown> };
  doc: Document.Parsed;
  // Something waits for a yes before it is shown.
  held: boolean;
  // Some of that is no card, so there is nothing in its place to say so.
  hidden: boolean;
  // Something new in here can put an address together, like a template.
  unsure: boolean;
  // What makes a card do more than show it, by where it is.
  found: ReadonlyMap<string, Found>;
  // Everything a piece of YAML says, also what the page does not get to see.
  // Not how it is written: the same with other quotes means the same.
  meaning: (node: Node) => string;
};

type Options = {
  // Home Assistant reads a file itself, with other rules for plain words.
  file: boolean;
  // What runs in the home already. Without it, everything is fine to show.
  trusted?: Trusted;
};

export type Trusted = {
  has: (key: string) => boolean;
  origins: readonly string[];
};

// What the dashboards that the home has now make their cards do.
export function trustIn(saved: readonly string[], file = false): Trusted {
  const found = new Map<string, Found>();
  for (const text of saved)
    try {
      for (const [key, one] of readShown(text, { file }).found)
        found.set(key, one);
    } catch {
      // It has a mistake in it, so nothing of it runs.
    }
  const texts = [...found.values()].filter(({ waits }) => waits);
  return {
    has: (key) => found.has(key),
    origins: [...new Set(texts.flatMap(({ text }) => originsIn(text)))],
  };
}

export type StandIn = {
  type: "custom:spook-draft-part";
  reason: "include" | "held";
  source: string;
  id: string;
};

// The same YAML gets the same name, wherever it moves to.
export function nameOf(text: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++)
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return `${text.length}-${hash.toString(16)}`;
}

const absent = Symbol("written somewhere else");

export function readShown(text: string, options: Options): Shown {
  const doc = parseDocument(text, {
    stringKeys: true,
    keepSourceTokens: true,
    logLevel: "error",
    prettyErrors: false,
  });
  const problem =
    doc.errors.length ||
    doc.warnings.some(({ code }) => code !== "TAG_RESOLVE_FAILED");
  // Problems in VS Code says where it is. Here it is enough that there is one.
  if (problem || !isMap(doc.contents)) throw new Error("Not a dashboard");

  let held = false;
  let hidden = false;
  let unsure = false;
  const all = new Map<string, Found>();
  // An alias can stand for a lot, and so can an alias in that. Stop in time.
  let copies = 10_000;

  const sourceOf = (node: Node) =>
    text.slice(node.range![0], node.range![1]).replaceAll("\r\n", "\n");
  // Tags are not part of the range of a node.
  const written = (node: Node) =>
    [node.tag, sourceOf(node).trim()].filter(Boolean).join(" ");

  const meanings = new WeakMap<Node, string>();

  function meaning(node: unknown, copied = false): string {
    if (copied && --copies < 0) throw new Error("Too many aliases");
    if (isAlias(node)) return meaning(node.resolve(doc), true);
    if (!isNode(node)) return "null";
    const before = meanings.get(node);
    if (before !== undefined) return before;

    let found = "null";
    if (isScalar(node))
      found = JSON.stringify(isTagged(node) ? node.source : scalar(node));
    else if (isSeq(node))
      found = `[${node.items.map((item) => meaning(item, copied)).join()}]`;
    else if (isMap(node))
      found = `{${node.items
        .map(({ key, value }) =>
          [key, value].map((part) => meaning(part, copied)).join(":"),
        )
        .sort()
        .join()}}`;
    if (isTagged(node)) found = `${node.tag} ${found}`;
    meanings.set(node, found);
    return found;
  }

  // Home Assistant does not make up a line break at the end of a file.
  const endsShort = (node: Scalar) =>
    options.file &&
    node.type?.startsWith("BLOCK_") &&
    node.range![2] >= text.length &&
    !text.endsWith("\n");

  function scalar(node: Scalar) {
    if (endsShort(node)) return String(node.source).replace(/\n$/, "");
    // With a tag of YAML itself, somebody says what it is.
    if (node.tag)
      return node.tag.endsWith(":str") ? String(node.source) : node.value;
    if (!options.file || node.type !== "PLAIN" || node.source === undefined)
      return node.value;
    const read = homeReads(node.source);
    if (read.type === "nothing") return null;
    if (read.type === "text" || read.type === "date") return node.source;
    return read.value;
  }

  // The value of a node by itself, for what comes from an anchor.
  function plain(node: unknown): unknown {
    if (--copies < 0) throw new Error("Too many aliases");
    if (isAlias(node)) return plain(node.resolve(doc));
    if (isScalar(node))
      return node.tag?.startsWith("!") ? written(node) : scalar(node);
    if (isSeq(node)) return node.items.map(plain);
    if (!isMap(node)) return null;

    const own: Record<string, unknown> = {};
    const merged: Record<string, unknown> = {};
    for (const { key, value } of node.items) {
      if (!isScalar(key)) continue;
      if (key.source !== "<<") {
        own[String(key.value)] = plain(value);
        continue;
      }
      const from = plain(value);
      for (const map of [from].flat().reverse())
        if (mapping(map)) Object.assign(merged, map);
    }
    return { ...merged, ...own };
  }

  const comesFromElsewhere = (node: Node) =>
    isAlias(node) ||
    (isMap(node) &&
      node.items.some(({ key }) => isScalar(key) && key.source === "<<"));

  const isTagged = (node: Node) => !!node.tag?.startsWith("!");

  function standIn(
    node: Node,
    reason: StandIn["reason"],
    source = written(node),
  ): Part {
    const value: StandIn = {
      type: "custom:spook-draft-part",
      reason,
      source: reason === "held" ? "" : source,
      id: nameOf(meaning(node)),
    };
    return { value, node, fixed: true, whole: true };
  }

  const isStandIn = ({ value }: Part) =>
    mapping(value) && value.type === "custom:spook-draft-part";

  // Any value without cards in it.
  function data(node: Node): Part | typeof absent {
    if (isTagged(node)) {
      if (!isScalar(node) || node.tag!.startsWith("!include")) return absent;
      return { value: written(node), node, fixed: true };
    }
    if (comesFromElsewhere(node))
      return { value: plain(node), node, fixed: true };
    if (isScalar(node)) return { value: scalar(node), node };
    if (isSeq(node)) return list(node, data);
    if (isMap(node)) return map(node);
    return { value: null, node };
  }

  // A stand-in for the first thing in here that is written in another file.
  function missing(node: Node): Node | undefined {
    if (isTagged(node) && data(node) === absent) return node;
    if (isSeq(node))
      return node.items.filter(isNode).map(missing).find(Boolean);
    if (isMap(node))
      return node.items
        .map(({ value }) => (isNode(value) ? missing(value) : undefined))
        .find(Boolean);
  }

  type Reader = (node: Node) => Part | typeof absent;

  function list(node: YAMLSeq, read: Reader, keep?: (part: Part) => boolean) {
    const items: Part[] = [];
    for (const [index, item] of node.items.entries()) {
      if (!isNode(item)) continue;
      const part = read(item);
      // One item less moves the others up. Leave the whole list out instead.
      if (part === absent) return absent;
      if (keep && !keep(part)) continue;
      part.at = { list: node, index };
      items.push(part);
    }
    return { value: items.map(({ value }) => value), node, items };
  }

  function map(
    node: YAMLMap,
    readers: Record<string, Reader> = {},
    // What the options are of, to leave out what waits for a yes.
    owner?: string,
  ): Part & { value: Record<string, unknown>; fields: Map<string, Part> } {
    const fields = new Map<string, Part>();
    const left: Pair[] = [];
    for (const pair of node.items) {
      if (!isScalar(pair.key)) continue;
      const key = String(pair.key.value);
      const child = pair.value;
      const reader = Object.hasOwn(readers, key) && readers[key];
      const part = isNode(child) ? (reader || data)(child) : { value: null };
      // What has a reader of its own has a stand-in for what waits.
      const isHeld =
        part !== absent && owner && !reader && waits(part, owner, key);
      hidden ||= !!isHeld;
      if (part === absent || isHeld) {
        left.push(pair);
        continue;
      }
      part.at = { map: node, pair };
      fields.set(key, part);
    }
    return {
      value: Object.fromEntries(
        [...fields].map(([key, { value }]) => [key, value]),
      ),
      node,
      fields,
      left,
    };
  }

  function waits(part: Part, owner?: string, option?: string) {
    let isHeld = false;
    for (const found of outsideTexts(part.value, owner, option)) {
      all.set(found.key, found);
      if (!options.trusted || options.trusted.has(found.key)) continue;
      if (found.waits) isHeld = true;
      else unsure = true;
    }
    held ||= isHeld;
    return isHeld;
  }

  // Home Assistant leaves out what is empty in these lists.
  const filled = (part: Part) => !!part.value;

  function parts(read: Reader, around?: (card: Part) => Part): Reader {
    return (node) => {
      if (isSeq(node) && !isTagged(node)) return list(node, read, filled);
      if (isScalar(node) && !isTagged(node) && node.value === null)
        return { value: null, node };
      const card = standIn(node, "include");
      const part = around?.(card) ?? card;
      return { value: [part.value], node, items: [part], fixed: true };
    };
  }

  function card(node: Node): Part | typeof absent {
    if (isTagged(node)) return standIn(node, "include");
    if (comesFromElsewhere(node))
      return { value: plain(node), node, fixed: true, whole: true };
    if (!isMap(node)) return data(node);

    const inner = { cards: parts(card), card };
    // Half a card would show an error that is not there after saving.
    const elsewhere = node.items
      .filter(
        ({ key }) => !(isScalar(key) && Object.hasOwn(inner, `${key.value}`)),
      )
      .map(({ value }) => (isNode(value) ? missing(value) : undefined))
      .find(Boolean);
    if (elsewhere) return standIn(node, "include", written(elsewhere));
    return { ...map(node, inner), whole: true };
  }

  const topCard: Reader = (node) => {
    const part = card(node);
    return part !== absent && waits(part) ? standIn(node, "held") : part;
  };

  const badge: Reader = (node) => {
    const part = topCard(node);
    if (part === absent) return part;
    // The way Home Assistant writes them out itself.
    if (typeof part.value === "string" && part.value)
      part.value = { type: "entity", entity: part.value, show_name: true };
    else if (mapping(part.value) && !part.value.type)
      part.value = { type: "entity", ...part.value };
    return { ...part, whole: true };
  };

  // It comes from an anchor, so it is all or nothing.
  const copied = (node: Node, owner: string): Part => {
    const part = { value: plain(node), node, fixed: true, whole: true };
    return waits(part, owner) ? standIn(node, "held") : part;
  };

  const sectionOf = (part: Part): Part => ({
    ...part,
    value: { type: "grid", cards: [part.value] },
  });

  function section(node: Node): Part | typeof absent {
    if (isTagged(node)) return sectionOf(standIn(node, "include"));
    if (comesFromElsewhere(node)) {
      const part = copied(node, "section");
      return isStandIn(part) ? sectionOf(part) : part;
    }
    if (!isMap(node)) return data(node);

    const part = map(
      node,
      { cards: parts(topCard), sections: parts(section, sectionOf) },
      "section",
    );
    const title = part.fields.get("title");
    if (!title?.value) return { ...part, whole: true };

    // Home Assistant turns the title of a section into a heading card.
    const { title: heading, ...value } = part.value;
    if (value.strategy) return { ...part, value, whole: true };
    const cards: Part = part.fields.get("cards") ?? { value: [], items: [] };
    const made: Part = {
      value: { type: "heading", heading },
      at: title.at,
    };
    const items = [made, ...(cards.items ?? [])];
    const all = { ...cards, items, value: items.map((item) => item.value) };
    return {
      ...part,
      value: { ...value, cards: all.value },
      fields: new Map(part.fields).set("cards", all),
      whole: true,
    };
  }

  const viewOf = (part: Part): Part => ({
    ...part,
    value: {
      title: mapping(part.value) ? part.value.source : "",
      cards: [part.value],
    },
  });

  function view(node: Node): Part | typeof absent {
    if (isTagged(node)) return viewOf(standIn(node, "include"));
    if (comesFromElsewhere(node)) {
      const part = copied(node, "view");
      return isStandIn(part) ? viewOf(part) : part;
    }
    if (!isMap(node)) return data(node);

    // Home Assistant fills in a view with a strategy by itself.
    if (node.has("strategy")) {
      const part = map(node);
      return waits(part, "view")
        ? viewOf(standIn(node, "held"))
        : { ...part, whole: true };
    }
    const around: Reader = (child) =>
      isMap(child) && !isTagged(child) && !comesFromElsewhere(child)
        ? map(child, { card: topCard, badges: parts(badge) }, "view")
        : data(child);
    const part = map(
      node,
      {
        cards: parts(topCard),
        badges: parts(badge),
        sections: parts(section, sectionOf),
        header: around,
        footer: around,
      },
      "view",
    );
    return { ...part, whole: true };
  }

  function dashboard(node: YAMLMap): Shown["root"] {
    if (!node.has("strategy"))
      return map(node, { views: parts(view, viewOf) }, "dashboard");
    const part = map(node);
    if (!waits(part, "dashboard")) return part;
    // Without its strategy there is nothing left of it.
    const { value } = viewOf(standIn(node, "held"));
    return { value: { views: [value] }, node, fixed: true };
  }

  const root = dashboard(doc.contents);
  return { root, doc, held, hidden, unsure, found: all, meaning };
}

type Path = (string | number)[];

export function partAt(root: Part, path: readonly unknown[]) {
  let part: Part | undefined = root;
  for (const step of path)
    part =
      typeof step === "number"
        ? part?.items?.[step]
        : typeof step === "string"
          ? part?.fields?.get(step)
          : undefined;
  return part;
}

// Where a part is in the text, without the spaces and comments after it.
export function rangeOf(text: string, part: Part) {
  const node =
    part.node ??
    (part.at && "pair" in part.at && isNode(part.at.pair.key)
      ? part.at.pair.key
      : undefined);
  if (!node?.range) return;
  let end = node.range[1];
  while (end > node.range[0] && /\s/.test(text[end - 1])) end--;
  return { start: node.range[0], end };
}

// The innermost view, section, card or badge around the cursor. A line counts
// from its start, so the dash of a card belongs to that card.
export function pathAt(text: string, root: Part, offset: number): Path {
  let first = text.lastIndexOf("\n", offset - 1) + 1;
  while (text[first] === " " || text[first] === "\t") first++;
  const at = Math.max(offset, first);

  let found: Path = [];
  function look(part: Part, path: Path) {
    if (part.whole && part.node) {
      const range = rangeOf(text, part);
      let start = range?.start ?? 0;
      if (start - first < 80 && text.slice(first, start).trim() === "-")
        start = first;
      if (!range || at < start || offset > range.end) return;
      found = path;
    }
    part.items?.forEach((item, index) => look(item, [...path, index]));
    part.fields?.forEach((field, key) => look(field, [...path, key]));
  }
  look(root, []);
  return found;
}
