import { t } from "../../../i18n.ts";
import { optionItem } from "../../completion/completion-items.ts";
import {
  entityOptions,
  hasEntityOptions,
} from "../../completion/entity-options.ts";
import { optionValues, type Entity } from "../../home/entities.ts";
import { typo } from "../input-schema.ts";

function replacement(value: string, quote: string) {
  const delimiter = !quote && /^[yn]$/i.test(value) ? '"' : quote;
  return delimiter + optionItem({ value }, delimiter).insertText + delimiter;
}

export function optionProblem(
  action: string,
  field: string,
  { text, quote }: { text: string; quote: string },
  entities: Entity[],
): { message: string; replacements: string[] } | undefined {
  if (
    !hasEntityOptions(action, field) ||
    !entities.length ||
    !["", "'", '"'].includes(quote) ||
    !optionValues([text])?.complete ||
    new Set(entities.map(({ id }) => id)).size !== entities.length
  )
    return;

  // Home Assistant passes arbitrary effects and media inputs to integrations.
  // Only point out likely misspellings, never declare those strings invalid.
  const custom =
    action.startsWith("light.") || action.startsWith("media_player.");
  if (
    custom &&
    (text.length < 3 || /^(off|none|random|white|colorloop)$/i.test(text))
  )
    return;

  const lists: Set<string>[] = [];
  const missing: string[] = [];
  for (const entity of entities) {
    if (
      !entity.state ||
      entity.state === "unknown" ||
      entity.state === "unavailable"
    )
      return;
    const values = entityOptions(action, field, entity, true);
    if (!values.length || !optionValues(values)?.complete) return;
    if (!values.includes(text)) missing.push(entity.id);
    lists.push(new Set(values));
  }
  if (!missing.length || (custom && missing.length < entities.length)) return;

  // A single replacement must work for every target, with its exact spelling.
  const [first, ...others] = lists;
  const shared = [...first].filter((value) =>
    others.every((list) => list.has(value)),
  );
  if (!shared.length) return;
  const normalized = text.toLowerCase();
  const exact = shared.filter((value) => value.toLowerCase() === normalized);
  if (custom && exact.length) return;
  // A different input number (HDMI 2 vs HDMI 3) is not a spelling mistake.
  const digits = text.replace(/\D/g, "");
  const choices = (
    exact.length
      ? exact
      : shared.filter(
          (value) =>
            (!custom || !digits || value.replace(/\D/g, "") === digits) &&
            typo(normalized, value.toLowerCase()),
        )
  ).slice(0, 3);
  if (custom && !choices.length) return;
  const message =
    missing.length === 1
      ? t(
          "“{0}” does not list “{1}” as a choice for {2}.",
          missing[0],
          text,
          field,
        )
      : t(
          "{0} selected entities do not list “{1}” as a choice for {2}.",
          missing.length,
          text,
          field,
        );
  const hint = choices.length
    ? " " +
      t(
        "Did you mean {0}?",
        choices.map((value) => `“${value}”`).join(t(" or ")),
      )
    : "";
  return {
    message: message + hint,
    replacements: choices.map((value) => replacement(value, quote)),
  };
}
