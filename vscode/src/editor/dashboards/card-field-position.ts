import { isScalar, type YAMLMap } from "yaml";

import { lineStart } from "../yaml/lines.ts";
import { cardSlots } from "./card-position.ts";
import { referenceSource } from "./reference-source.ts";

export function* typedCards(root: YAMLMap, safe: ReadonlySet<YAMLMap>) {
  for (const map of cardSlots(root, safe)) {
    const type = map.get("type");
    yield { map, type: typeof type === "string" ? type : undefined };
  }
}

export function cardFieldPosition(text: string, offset: number) {
  return keyPosition(text, offset, typedCards);
}

// Find the key at the cursor in one of the given mappings.
export function keyPosition<Slot extends { map: YAMLMap }>(
  text: string,
  offset: number,
  slots: (root: YAMLMap, safe: ReadonlySet<YAMLMap>) => Iterable<Slot>,
) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const before = text.slice(lineStart(text, offset), offset);
  const match = /(?:^ *(?:- +)?|[{,] *)(["']?)([\w-]*)$/.exec(before);
  if (!match) return;
  const [, quote, left] = match;
  const right = /^[\w-]*/.exec(text.slice(offset))![0];
  const word = left + right;
  const start = offset - left.length;
  const end = offset + right.length;
  if (quote && text[end] !== quote) return;
  const tail = text.slice(end + quote.length);
  const colon = /^ *:/.test(tail);
  if (!colon && (quote || !/^(?: *(?:[,}]|\r?\n|$)| +#)/.test(tail))) return;

  // Preserve existing keys, especially type, so custom cards stay opaque.
  const source = referenceSource(
    colon ? text : text.slice(0, start) + "spook_probe: null" + tail,
  );
  if (!source) return;
  for (const { map, ...slot } of slots(source.root, source.safe)) {
    const existing: string[] = [];
    let found = false;
    for (const { key } of map.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      if (
        key.range?.[0] === start - quote.length &&
        (colon
          ? key.range[1] === end + quote.length && key.value === word
          : key.value === "spook_probe")
      )
        found = true;
      else existing.push(key.value);
    }
    if (!found) continue;
    return { ...slot, start, end, word, existing, colon };
  }
}
