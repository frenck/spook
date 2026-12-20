import { isScalar, isSeq } from "yaml";
import { optionItem } from "../../completion/completion-items.ts";
import { cardSlots } from "../card-position.ts";
import { referenceSource } from "../reference-source.ts";
import { coreOptions, coreLists } from "./core.ts";
import { displayOptions } from "./display.ts";
import { energyOptions, energyLists } from "./energy.ts";

const scalars = { ...coreOptions, ...displayOptions, ...energyOptions };
const lists = { ...coreLists, ...energyLists };
const keys = new Set(
  [...Object.values(scalars), ...Object.values(lists)].flatMap((fields) =>
    Object.keys(fields),
  ),
);

export function cardChoices(type: string, key: string, list = false) {
  const options = list ? lists : scalars;
  if (Object.hasOwn(options, type) && Object.hasOwn(options[type], key))
    return options[type][key];
}

// A card value can also occur in a flow list, or before the card's type.
// Probe the exact scalar, leaving sibling values intact for deduplication.
export function cardOptionPosition(text: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
  const match =
    /(?:^ *(?:- +)?|[{,\[] *)(?:(["']?)([\w-]+)\1 *:( *))?(["']?)([\w.-]*)$/.exec(
      before,
    );
  if (!match) return;
  const [, , field, gap, quote, left] = match;
  if (field ? !keys.has(field) : !/(?:- +|[\[,] *)["']?[\w.-]*$/.test(before))
    return;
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
  for (const card of cardSlots(source.root, source.safe)) {
    const type = card.get("type");
    if (typeof type !== "string") continue;
    for (const { key, value } of card.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      const list =
        isSeq(value) && !value.tag && !value.anchor ? value.items : undefined;
      if (list ? !list.some(here) : !here(value)) continue;
      const values = cardChoices(type, key.value, !!list);
      const first = !values && !list && !quote && start === end;
      const choices = first ? cardChoices(type, key.value, true) : values;
      if (!choices) return;
      const existing = new Set(
        list?.filter(isScalar).map((item) => item.value),
      );
      const options = choices
        .filter((choice) => !existing.has(choice))
        .map((choice) => {
          const bool = typeof choice === "boolean";
          const label = String(choice);
          const insertText = bool
            ? label
            : optionItem({ value: label }, quote).insertText;
          return {
            label,
            start: start - (bool ? quote.length : 0),
            end: end + (bool ? Number(closed) : 0),
            insertText: first
              ? space + "[" + insertText + "]"
              : space + insertText + (bool || closed ? "" : quote),
          };
        });
      return { type, key: key.value, start, end, options, choices };
    }
  }
}
