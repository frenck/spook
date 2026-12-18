import type { Entity } from "./entities.ts";
import type { Field, Option } from "./action-fields.ts";

export type Suggestion = {
  kind: "entity" | "action" | "field" | "option";
  label: string;
  detail?: string;
  description?: string;
  insertText?: string;
  required?: boolean;
  suggestValues?: boolean;
  replaceQuotes?: boolean;
};

export function entityDetail({ name, state, unit }: Entity) {
  return [name, [state, unit].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(" · ");
}

function optionText(option: Option, quote: string) {
  const { value } = option;
  if (option.type) return value;
  if (quote === "'") return value.replaceAll("'", "''");
  if (quote === '"') return JSON.stringify(value).slice(1, -1);
  if (
    /^[a-z_][a-z0-9_.-]*$/i.test(value) &&
    !/^(?:yes|no|on|off|true|false|null)$/i.test(value)
  )
    return value;
  return JSON.stringify(value);
}

export function fieldItem({
  id,
  required,
  detail,
  description,
  suggestValues,
}: Field): Suggestion {
  return {
    kind: "field",
    label: id,
    insertText: id + ": ",
    required,
    suggestValues,
    detail: [required && "Required", detail].filter(Boolean).join(" · "),
    description,
  };
}

export function optionItem(option: Option, quote: string): Suggestion {
  return {
    kind: "option",
    label: option.value,
    detail: option.label,
    insertText: optionText(option, quote),
    replaceQuotes: !!option.type && (quote === "'" || quote === '"'),
  };
}

export function entityItems(
  entities: Entity[],
  domains?: string[],
): Suggestion[] {
  return entities
    .filter(({ id }) => !domains || domains.includes(id.split(".")[0]))
    .map((entity) => ({
      kind: "entity",
      label: entity.id,
      detail: entityDetail(entity),
    }));
}
