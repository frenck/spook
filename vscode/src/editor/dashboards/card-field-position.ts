import { isScalar } from "yaml";
import { cardSlots } from "./card-position.ts";
import { referenceSource } from "./reference-source.ts";

export function cardFieldPosition(text: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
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
  for (const card of cardSlots(source.root, source.safe)) {
    const existing: string[] = [];
    let found = false;
    for (const { key } of card.items) {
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
    const type = card.get("type");
    return {
      start,
      end,
      word,
      type: typeof type === "string" ? type : undefined,
      existing,
      colon,
    };
  }
}
