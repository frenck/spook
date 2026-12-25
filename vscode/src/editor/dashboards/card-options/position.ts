import { isScalar } from "yaml";

import { optionItem } from "../../completion/completion-items.ts";
import { typedCards } from "../card-field-position.ts";
import { coreLists, coreOptions } from "./core.ts";
import { displayOptions } from "./display.ts";
import { energyLists, energyOptions } from "./energy.ts";
import { probeOption } from "./probe.ts";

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

export function cardOptionPosition(text: string, offset: number) {
  const match = probeOption(text, offset, keys, typedCards);
  if (!match?.type) return;
  const { type, field, start, end, quote, closed, space, list } = match;
  const values = cardChoices(type, field, !!list);
  const first = !values && !list && !quote && start === end;
  const choices = first ? cardChoices(type, field, true) : values;
  if (!choices) return;
  const existing = new Set(list?.filter(isScalar).map((item) => item.value));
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
  return { type, key: field, start, end, options, choices };
}
