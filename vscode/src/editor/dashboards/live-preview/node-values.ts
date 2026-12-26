import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  type Scalar,
} from "yaml";

import { mapping } from "../../../protocol/values.ts";
import { homeReads } from "../../yaml/home-reads.ts";
import type { YamlDocument } from "../../yaml/parse.ts";
import { rangeIn } from "./places.ts";

// A tag of Home Assistant, like !include or !secret.
export const isTagged = (node: Node) => !!node.tag?.startsWith("!");

export const comesFromElsewhere = (node: Node) =>
  isAlias(node) ||
  (isMap(node) &&
    node.items.some(({ key }) => isScalar(key) && key.source === "<<"));

// What the YAML of one dashboard means to Home Assistant.
export class NodeValues {
  private readonly text: string;
  private readonly doc: YamlDocument;
  // Home Assistant reads a file itself, with other rules for plain words.
  private readonly isFile: boolean;
  private readonly meanings = new WeakMap<Node, string>();
  // An alias can stand for a lot, and so can an alias in that. Stop in time.
  private copies = 10_000;

  constructor(text: string, doc: YamlDocument, isFile: boolean) {
    this.text = text;
    this.doc = doc;
    this.isFile = isFile;
  }

  // The text of a node. Its tag is not part of its range.
  written(node: Node) {
    const [start, end] = rangeIn(node);
    const source = this.text.slice(start, end).replaceAll("\r\n", "\n");
    return [node.tag, source.trim()].filter(Boolean).join(" ");
  }

  // Everything a node says, whichever way it is written.
  meaning(node: unknown, copied = false): string {
    if (copied) this.countCopy();
    if (isAlias(node)) return this.meaning(node.resolve(this.doc), true);
    if (!isNode(node)) return "null";
    const before = this.meanings.get(node);
    if (before !== undefined) return before;

    let found = "null";
    if (isScalar(node))
      found = JSON.stringify(isTagged(node) ? node.source : this.scalar(node));
    else if (isSeq(node))
      found = `[${node.items.map((item) => this.meaning(item, copied)).join()}]`;
    else if (isMap(node))
      found = `{${node.items
        .map(({ key, value }) =>
          [key, value].map((part) => this.meaning(part, copied)).join(":"),
        )
        .sort()
        .join()}}`;
    if (isTagged(node)) found = `${node.tag} ${found}`;
    this.meanings.set(node, found);
    return found;
  }

  scalar(node: Scalar) {
    if (this.endsShort(node)) return String(node.source).replace(/\n$/, "");
    // A tag of YAML itself says what it is.
    if (node.tag)
      return node.tag.endsWith(":str") ? String(node.source) : node.value;
    if (!this.isFile || node.type !== "PLAIN" || node.source === undefined)
      return node.value;
    const read = homeReads(node.source);
    if (read.type === "nothing") return null;
    if (read.type === "text" || read.type === "date") return node.source;
    return read.value;
  }

  // The value of a node by itself, for what comes from an anchor.
  plain(node: unknown): unknown {
    this.countCopy();
    if (isAlias(node)) return this.plain(node.resolve(this.doc));
    if (isScalar(node))
      return isTagged(node) ? this.written(node) : this.scalar(node);
    if (isSeq(node)) return node.items.map((item) => this.plain(item));
    if (!isMap(node)) return null;

    const own: Record<string, unknown> = {};
    const merged: Record<string, unknown> = {};
    for (const { key, value } of node.items) {
      if (!isScalar(key)) continue;
      if (key.source !== "<<") {
        own[String(key.value)] = this.plain(value);
        continue;
      }
      const from = this.plain(value);
      for (const map of [from].flat().reverse())
        if (mapping(map)) Object.assign(merged, map);
    }
    return { ...merged, ...own };
  }

  private countCopy() {
    if (--this.copies < 0) throw new Error("Too many aliases");
  }

  // Home Assistant does not make up a line break at the end of a file.
  private endsShort(node: Scalar) {
    return (
      this.isFile &&
      node.type?.startsWith("BLOCK_") &&
      rangeIn(node)[2] >= this.text.length &&
      !this.text.endsWith("\n")
    );
  }
}
