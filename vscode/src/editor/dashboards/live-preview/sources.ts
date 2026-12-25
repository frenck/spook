import { isMap, isSeq } from "yaml";

import { mapping } from "../../../protocol/values.ts";
import { lineStart } from "../../yaml/lines.ts";
import type { Span } from "../../yaml/spans.ts";
import type { Edit } from "../../yaml/spans.ts";
import { applyEdits } from "../../yaml/spans.ts";
import type { Piece } from "./lines.ts";
import { flowStart, type placesIn, trimmedEnd } from "./places.ts";
import { canonical } from "./plan.ts";
import { Refusal } from "./refusal.ts";
import { nameOf, type Part, type Shown } from "./shown.ts";

type Places = ReturnType<typeof placesIn>;

// Every view, section, card and badge.
function* wholesIn(part: Part): Generator<Part> {
  if (part.whole && part.node && mapping(part.value)) yield part;
  for (const item of part.items ?? []) yield* wholesIn(item);
  for (const field of part.fields?.values() ?? []) yield* wholesIn(field);
}

export const namesIn = ({ root }: Shown): ReadonlySet<string> =>
  new Set([...wholesIn(root)].map(({ value }) => nameOf(canonical(value))));

// The text of an item of a list as it is, with the changes in it that somebody
// made there.
export function pieceOf(
  text: string,
  { units }: Places,
  part: Part,
  changes: () => Edit[] = () => [],
): Piece {
  const { at, node } = part;
  if (!at || !("list" in at) || !node?.range) throw new Refusal("unsafe");

  let comments: string[] = [];
  let start: number;
  let end: number;
  if (at.list.flow) {
    start = flowStart(at.list, at.index);
    end = trimmedEnd(text, start, node.range[1]);
  } else {
    const unit = units(at.list)[at.index];
    const line = lineStart(text, unit.content);
    const dash = text.slice(line).search(/\S/);
    comments = text
      .slice(unit.start, line)
      .split("\n")
      .slice(0, -1)
      .map((row) => row.slice(dash));
    start = unit.content;
    end = unit.end - 1;
  }

  const edits = changes().map((edit) => ({
    start: edit.start - start,
    end: edit.end - start,
    text: edit.text,
  }));
  // Its last line can have an edit that includes the end of that line.
  const slice = text.slice(start, end) + "\n";
  if (edits.some((edit) => edit.start < 0 || edit.end > slice.length))
    throw new Refusal("unsafe");

  const indent = start - lineStart(text, start);
  const lines = applyEdits(slice, edits)
    .replace(/\n$/, "")
    .split("\n")
    .map((line, index) => {
      if (!index || !line.trim()) return index ? "" : line;
      const spaces = line.search(/\S/);
      if (spaces < indent && line[spaces] !== "#") throw new Refusal("unsafe");
      return line.slice(Math.min(indent, spaces));
    });
  const block = (isMap(node) || isSeq(node)) && !node.flow;
  return { comments, lines, block, isList: isSeq(node) };
}

// Finds a card by what it says, to use its text for a copy of it or for one
// that ends up in something new.
export function sourcesIn(text: string, shown: Shown, places: Places) {
  const written = new Map<string, Part[]>();
  for (const part of wholesIn(shown.root)) {
    const name = canonical(part.value);
    written.set(name, [...(written.get(name) ?? []), part]);
  }

  // With every place that says the same.
  return (value: unknown): { piece: Piece; alike: Span[] } | undefined => {
    if (!mapping(value)) return;
    const parts = written.get(canonical(value));
    if (!parts) return;
    const meanings = parts.map((part) => shown.meaning(part.node!));
    if (new Set(meanings).size > 1) throw new Refusal("alike");
    const alike = parts.map(places.placeOf);
    return { piece: pieceOf(text, places, parts[0]), alike };
  };
}
