import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import type { Edit, Span } from "../../yaml/spans.ts";
import { commentsIn } from "./check.ts";
import { joined } from "./edits.ts";
import {
  fieldLines,
  flowText,
  linesText,
  type Piece,
  scalarInFlow,
  step,
} from "./lines.ts";
import type { Part } from "./part-reader.ts";
import { Pieces } from "./pieces.ts";
import {
  flowPlaces,
  listIndentIn,
  placesIn,
  rangeIn,
  type Unit,
} from "./places.ts";
import { type Entry, type Plan, planChange } from "./plan.ts";
import { Refusal } from "./refusal.ts";
import { Replacer } from "./replacer.ts";
import { dropFields, flowEdits, itemEdits, type Row } from "./row-edits.ts";
import type { ShownDashboard } from "./shown.ts";
import { pieceOf, sourcesIn } from "./sources.ts";

export type TextChange = {
  edits: Edit[];
  // What went on purpose, and the values that got another one in their place.
  gone: Span[];
  replaced: Span[];
  // What looked the same as something that went or was copied. With other text
  // in one of those by now, it could be about the wrong one.
  guessed: Span[];
};

// A field that was not there, with its lines when those are known.
type AddedField = {
  key: string;
  value: unknown;
  after?: string;
  piece?: Piece;
};

class ChangeWriter {
  private readonly text: string;
  private readonly shown: ShownDashboard;
  private readonly comments: ReturnType<typeof commentsIn>;
  private readonly places: ReturnType<typeof placesIn>;
  private readonly listIndent: number;
  private readonly pieces: Pieces;
  private readonly replacer: Replacer;
  private readonly dropped: Span[] = [];

  constructor(
    text: string,
    shown: ShownDashboard,
    sourceBefore: (value: unknown) => Piece | undefined,
  ) {
    this.text = text;
    this.shown = shown;
    const comments = (this.comments = commentsIn(text));
    const places = (this.places = placesIn(text));
    const listIndent = listIndentIn(text, shown.root.node, step);
    this.listIndent = listIndent;
    const pieces = new Pieces(
      sourcesIn(text, shown, places),
      sourceBefore,
      listIndent,
    );
    this.pieces = pieces;
    this.replacer = new Replacer({
      text,
      comments,
      units: places.units,
      pieces,
      listIndent,
    });
  }

  write(next: unknown): TextChange {
    const { root } = this.shown;
    const { placeOf } = this.places;
    const { plan, gone, anyNew, guesses } = planChange(root, next, (part) =>
      this.behind(part),
    );
    const edits = joined(this.editsFor(root, plan));
    for (const part of gone) if (part.node) this.dropped.push(placeOf(part));
    return {
      edits,
      // Next to something new, what went can be the old version of it. Then
      // the card is still there, and so has to be what it had.
      gone: anyNew ? [] : this.dropped,
      replaced: this.replacer.replaced,
      guessed: [...this.pieces.guessed, ...guesses.map(placeOf)],
    };
  }

  // What the page does not know of a card: it helps to tell two of them apart.
  private behind(part: Part) {
    const { node, left = [] } = part;
    const { meaning } = this.shown;
    const range = this.places.placeOf(part);
    return {
      meaning: meaning(node),
      left: left
        .flatMap(({ key, value }) => [key, value])
        .map((each) => (isNode(each) ? meaning(each) : ""))
        .join(),
      comments: this.comments
        .filter(({ at }) => at >= range.start && at < range.end)
        .map(({ what }) => what),
    };
  }

  private pieceIn(entry: Exclude<Entry, { kind: "stays" }>) {
    if (entry.kind === "new") return this.pieces.pieceFor(entry.value);
    return pieceOf(this.text, this.places, entry.part, () =>
      joined(this.editsFor(entry.part, entry.plan)),
    );
  }

  // The lines for a list that was not there yet, or empty.
  private listOf(entries: Entry[]) {
    return this.pieces.listOf(
      entries.flatMap((entry) =>
        // What Spook made up is not in the YAML.
        entry.kind === "stays" ? [] : [this.pieceIn(entry)],
      ),
    );
  }

  private editsFor(part: Part, plan: Plan): Edit[] {
    switch (plan.kind) {
      case "same":
        return [];
      case "replace":
        return this.replacer.replace(part, plan.value);
      case "map":
        return this.mapEdits(part, plan);
      case "list":
        return this.listEdits(part, plan);
    }
  }

  private mapEdits(
    part: Part,
    { changed, removed, added }: Extract<Plan, { kind: "map" }>,
  ): Edit[] {
    const { node } = part;
    if (!isMap(node)) throw new Refusal("unsafe");
    const fresh: AddedField[] = [...added];
    const edits = changed.flatMap(({ part: field, key, plan }) => {
      // The cards of a section that only has a title are not written yet.
      if (field.node || field.at || plan.kind !== "list")
        return this.editsFor(field, plan);
      fresh.push({ key, value: [], piece: this.listOf(plan.entries) });
      return plan.removed.flatMap((item) => this.dropTitle(node, item));
    });

    const indexOf = (name: string) =>
      node.items.findIndex(({ key }) => isScalar(key) && key.value === name);
    for (const { key } of fresh)
      if (indexOf(key) >= 0) throw new Refusal("elsewhere");
    const gone = removed.map((key) => {
      const index = indexOf(key);
      if (index < 0) throw new Refusal("elsewhere");
      return index;
    });

    if (node.flow) {
      const items = fresh.map(({ key, value }) => ({
        index: node.items.length,
        text: `${scalarInFlow(key)}: ${flowText(value)}`,
      }));
      return [...edits, ...this.flowEdits(node, gone, items)];
    }
    const all = this.places.units(node);
    if (gone.length < node.items.length)
      return [
        ...edits,
        ...this.drop(node, gone),
        ...this.addFields(all, fresh, indexOf),
      ];
    if (!fresh.length) return this.replacer.empty(part, "{}");
    return this.replacer.replace(
      part,
      Object.fromEntries(fresh.map(({ key, value }) => [key, value])),
    );
  }

  private addFields(
    all: Unit[],
    added: AddedField[],
    indexOf: (name: string) => number,
  ): Edit[] {
    const { content } = all[0];
    const indent = " ".repeat(content - lineStart(this.text, content));
    const indexes = new Map<string, number>();
    return added.map(({ key, value, after, piece }) => {
      let index = after === undefined ? -1 : indexOf(after);
      // The one before it can be new as well.
      if (index < 0) index = indexes.get(after ?? "") ?? all.length - 1;
      indexes.set(key, index);
      const lines = fieldLines(
        key,
        piece ?? this.pieces.pieceFor(value),
        this.listIndent,
      );
      const { end } = all[index];
      return { start: end, end, text: linesText(lines, indent) };
    });
  }

  private drop(node: YAMLMap, gone: number[]) {
    const all = this.places.units(node);
    for (const index of gone) this.dropped.push(all[index]);
    return dropFields(this.text, all, gone);
  }

  // The title of a section, once its heading is a card like any other.
  private dropTitle(node: YAMLMap, { node: written, at }: Part): Edit[] {
    if (written || !at || !("pair" in at)) return [];
    return this.drop(node, [node.items.indexOf(at.pair)]);
  }

  private listEdits(
    part: Part,
    { entries, removed }: Extract<Plan, { kind: "list" }>,
  ): Edit[] {
    const { node } = part;
    const edits = removed.flatMap((item) =>
      item.at && "map" in item.at ? this.dropTitle(item.at.map, item) : [],
    );
    for (const entry of entries)
      if (entry.kind === "stays") {
        if (!entry.part.node && entry.plan.kind !== "same")
          throw new Refusal("unsafe");
        edits.push(...this.editsFor(entry.part, entry.plan));
      }

    const gone = removed.flatMap((item) =>
      item.node && item.at && "index" in item.at ? [item.at.index] : [],
    );
    const isNew = entries.some(({ kind }) => kind !== "stays");
    if (!gone.length && !isNew) return edits;
    if (!isSeq(node) || !node.items.length)
      return [
        ...edits,
        ...this.replacer.replace(part, [], this.listOf(entries)),
      ];
    if (node.flow)
      return [
        ...edits,
        ...this.flowEdits(node, gone, this.itemsInFlow(entries)),
      ];

    const all = this.places.units(node);
    if (gone.length === all.length && !isNew)
      return [...edits, ...this.replacer.empty(part, "[]")];
    const rows = entries.flatMap((entry): Row[] => {
      if (entry.kind !== "stays") return [{ piece: this.pieceIn(entry) }];
      const { at } = entry.part;
      return at && "index" in at ? [{ index: at.index }] : [];
    });
    return [...edits, ...itemEdits(this.text, all, gone, rows)];
  }

  // What is new in a list between brackets, and in front of which one it goes.
  private itemsInFlow(entries: Entry[]) {
    const items: { index: number; text: string }[] = [];
    let index = 0;
    for (const entry of entries) {
      if (entry.kind === "stays") {
        const { at } = entry.part;
        if (at && "index" in at) index = at.index + 1;
        continue;
      }
      const piece =
        entry.kind === "moves"
          ? this.pieceIn(entry)
          : this.pieces.sourceFor(entry.value);
      if (piece?.comments.length) throw new Refusal("unsafe");
      const isOneLine = piece && !piece.block && piece.lines.length === 1;
      const text = isOneLine ? piece.lines[0] : flowText(entry.value);
      items.push({ index, text });
    }
    return items;
  }

  private flowEdits(
    node: YAMLSeq | YAMLMap,
    gone: number[],
    added: { index: number; text: string }[],
  ) {
    const [start, end] = rangeIn(node);
    if (this.replacer.hasNote(start + 1, end - 1)) throw new Refusal("unsafe");
    return flowEdits(this.text, node, flowPlaces(node), gone, added);
  }
}

// Writes the YAML for a dashboard, from a text that ends with a line break and
// only has the short kind of those.
export function writeChange(
  text: string,
  shown: ShownDashboard,
  next: unknown,
  // For a card that was deleted and is back now. Its own text says more than
  // what the page has of it.
  sourceBefore: (value: unknown) => Piece | undefined,
): TextChange {
  return new ChangeWriter(text, shown, sourceBefore).write(next);
}
