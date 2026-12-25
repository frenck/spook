import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

import { mapping } from "../../../protocol/values.ts";
import {
  comesFromElsewhere,
  isTagged,
  type NodeValues,
} from "./node-values.ts";
import { type OutsideAccess, outsideTexts } from "./outside.ts";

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

// What runs in the home already, and the addresses that it loads from.
export type Trust = {
  has: (key: string) => boolean;
  origins: readonly string[];
};

type StandIn = {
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

// The value is in another file, so this YAML does not have it.
export const absent = Symbol("written somewhere else");

// Reads one node. The readers of views and cards call each other.
export type Reader = (node: Node) => Part | typeof absent;

export const isStandIn = ({ value }: Part) =>
  mapping(value) && value.type === "custom:spook-draft-part";

// Home Assistant leaves out what is empty in the lists of a dashboard.
const isFilled = (part: Part) => !!part.value;

// Reads the parts of a dashboard, and leaves out what waits for a yes.
export class PartReader {
  // Something waits for a yes before it is shown.
  held = false;
  // Some of that is no card, so there is nothing in its place to say so.
  hidden = false;
  // Something new in here can put an address together, like a template.
  unsure = false;
  // What makes a card do more than show it, by where it is.
  readonly found = new Map<string, OutsideAccess>();
  private readonly values: NodeValues;
  // Without it, everything is fine to show.
  private readonly trusted: Trust | undefined;

  constructor(values: NodeValues, trusted?: Trust) {
    this.values = values;
    this.trusted = trusted;
  }

  standIn(
    node: Node,
    reason: StandIn["reason"],
    source = this.values.written(node),
  ): Part {
    const value: StandIn = {
      type: "custom:spook-draft-part",
      reason,
      source: reason === "held" ? "" : source,
      id: nameOf(this.values.meaning(node)),
    };
    return { value, node, fixed: true, whole: true };
  }

  // Any value without cards in it.
  data(node: Node): Part | typeof absent {
    if (isTagged(node)) {
      if (!isScalar(node) || node.tag?.startsWith("!include")) return absent;
      return { value: this.values.written(node), node, fixed: true };
    }
    if (comesFromElsewhere(node))
      return { value: this.values.plain(node), node, fixed: true };
    if (isScalar(node)) return { value: this.values.scalar(node), node };
    if (isSeq(node)) return this.list(node, (item) => this.data(item));
    if (isMap(node)) return this.map(node);
    return { value: null, node };
  }

  map(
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
      const reader = Object.hasOwn(readers, key) ? readers[key] : undefined;
      let part: Part | typeof absent = { value: null };
      if (isNode(child)) part = reader ? reader(child) : this.data(child);
      // What has a reader of its own has a stand-in for what waits.
      const isHeld =
        part !== absent && owner && !reader && this.waits(part, owner, key);
      if (isHeld) this.hidden = true;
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

  // A list of cards, or of what holds them. When the whole list is in another
  // file, one stand-in takes its place, with what goes around it.
  parts(read: Reader, around?: (card: Part) => Part): Reader {
    return (node) => {
      if (isSeq(node) && !isTagged(node))
        return this.list(node, read, isFilled);
      if (isScalar(node) && !isTagged(node) && node.value === null)
        return { value: null, node };
      const card = this.standIn(node, "include");
      const part = around?.(card) ?? card;
      return { value: [part.value], node, items: [part], fixed: true };
    };
  }

  // It comes from an anchor, so it is all or nothing.
  copied(node: Node, owner: string): Part {
    const value = this.values.plain(node);
    const part = { value, node, fixed: true, whole: true };
    return this.waits(part, owner) ? this.standIn(node, "held") : part;
  }

  waits(part: Part, owner?: string, option?: string) {
    let isHeld = false;
    for (const found of outsideTexts(part.value, owner, option)) {
      this.found.set(found.key, found);
      if (!this.trusted || this.trusted.has(found.key)) continue;
      if (found.waits) isHeld = true;
      else this.unsure = true;
    }
    this.held ||= isHeld;
    return isHeld;
  }

  // The first thing in here that is written in another file.
  missing(node: Node): Node | undefined {
    if (isTagged(node) && this.data(node) === absent) return node;
    if (isSeq(node)) return this.firstMissing(node.items);
    if (isMap(node))
      return this.firstMissing(node.items.map(({ value }) => value));
  }

  private firstMissing(nodes: unknown[]) {
    for (const node of nodes) {
      const missing = isNode(node) ? this.missing(node) : undefined;
      if (missing) return missing;
    }
  }

  private list(node: YAMLSeq, read: Reader, keep?: (part: Part) => boolean) {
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
}
