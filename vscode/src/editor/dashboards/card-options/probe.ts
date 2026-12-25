import { isScalar, isSeq, type YAMLMap } from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import { referenceSource } from "../reference-source.ts";
// A card value can also occur in a flow list, or before the card's type.
// Probe the exact scalar, leaving sibling values intact for deduplication.
export function probeOption<Slot extends { map: YAMLMap }>(
  text: string,
  offset: number,
  keys: ReadonlySet<string>,
  slots: (root: YAMLMap, safe: ReadonlySet<YAMLMap>) => Iterable<Slot>,
) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const before = text.slice(lineStart(text, offset), offset);
  const match =
    /(?:^ *(?:- +)?|[{,[] *)(?:(["']?)([\w-]+)\1 *:( *))?(["']?)([\w.-]*)$/.exec(
      before,
    );
  if (!match) return;
  const [, , field, gap, quote, left] = match;
  if (field ? !keys.has(field) : !/(?:- +|[[,] *)["']?[\w.-]*$/.test(before))
    return;
  if (quote && gap === "") return;
  const start = offset - left.length;
  const end = offset + /^[\w.-]*/.exec(text.slice(offset))![0].length;
  const closed = !!quote && text[end] === quote;
  const tail = text.slice(end + Number(closed));
  if (!/^(?: *(?:[,}\]]|\r?\n|$)| +#)/.test(tail)) return;
  const space = gap === "" ? " " : "";
  const head = text.slice(0, start - quote.length) + space;
  const source = referenceSource(head + "spook_option" + tail);
  if (!source) return;
  const here = (node: unknown) =>
    isScalar(node) &&
    !node.tag &&
    !node.anchor &&
    node.range?.[0] === head.length &&
    node.value === "spook_option";
  for (const slot of slots(source.root, source.safe)) {
    for (const { key, value } of slot.map.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      const list =
        isSeq(value) && !value.tag && !value.anchor ? value.items : undefined;
      if (list ? !list.some(here) : !here(value)) continue;

      return {
        ...slot,
        field: key.value,
        start,
        end,
        quote,
        closed,
        space,
        list: list?.filter((item) => !here(item)),
      };
    }
  }
}
