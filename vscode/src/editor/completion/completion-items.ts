import { t } from "../../i18n.ts";
import type { HoverCard } from "../hover/hover-card.ts";
import type { Field, Option } from "./action-fields.ts";

export type Suggestion = {
  kind: "entity" | "action" | "field" | "option";
  label: string;
  detail?: string;
  description?: string;
  insertText?: string;
  filterText?: string;
  displayName?: string;
  card?: HoverCard;
  entityPreview?: {
    label: { label: string; description: string };
    card: () => HoverCard;
  };
  opensMapping?: boolean;
  required?: boolean;
  suggestValues?: boolean;
  replaceQuotes?: boolean;
};

// How YAML writes a value, inside the quotes that are there already.
export function optionText(option: Option, quote: string) {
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

export function fieldKey(id: string, quote = "") {
  return quote + optionText({ value: id }, quote) + quote;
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
    insertText: fieldKey(id) + ": ",
    required,
    suggestValues,
    detail: [required && t("Required"), detail].filter(Boolean).join(" · "),
    description,
  };
}

export function mappingItem(id: string): Suggestion {
  return { ...fieldItem({ id, required: false }), opensMapping: true };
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
