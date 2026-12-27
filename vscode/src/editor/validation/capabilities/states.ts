import { t } from "../../../i18n.ts";
import { fieldKey } from "../../completion/completion-items.ts";
import { binaryState, type Entity, stateList } from "../../home/entities.ts";
import { typo } from "../input-schema.ts";
import type { Comparison } from "./calls.ts";

export function stateProblems({ id, values }: Comparison, entity: Entity) {
  // A current reading alone cannot tell us which states are possible.
  const { options, partial } = stateList(entity);
  if (
    partial ||
    !entity.state ||
    ["unknown", "unavailable"].includes(entity.state)
  )
    return [];
  const choices =
    binaryState(entity) && !options.length
      ? ["on", "off"]
      : /^(?:select|input_select|climate)\./.test(id)
        ? options
        : [];
  if (!choices.includes(entity.state)) return [];
  const used = new Set(values.map((value) => value.text));
  return values.flatMap(({ text, quote, start, end }) => {
    if (
      choices.includes(text) ||
      ["unknown", "unavailable"].includes(text) ||
      !/^[\p{L}][\p{L} _-]{1,63}$/u.test(text)
    )
      return [];
    const lower = text.toLowerCase();
    const exact = choices.filter((choice) => choice.toLowerCase() === lower);
    const matches = exact.length
      ? exact
      : choices.filter(
          (choice) => text.length >= 3 && typo(lower, choice.toLowerCase()),
        );
    const [suggestion] = matches;
    if (
      matches.length !== 1 ||
      used.has(suggestion) ||
      !/^[\p{L}][\p{L} _-]{1,63}$/u.test(suggestion)
    )
      return [];
    return [
      {
        code: "condition.state" as const,
        start,
        end,
        message: t(
          "For {0}, did you mean “{1}” instead of “{2}”?",
          id,
          suggestion,
          text,
        ),
        replacements: [fieldKey(suggestion, quote)],
      },
    ];
  });
}
