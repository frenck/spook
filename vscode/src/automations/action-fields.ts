import { actionMetadata, mapping } from "./action-catalog.ts";

type Field = {
  id: string;
  required: boolean;
  suggestValues?: boolean;
  detail?: string;
  description?: string;
};

export type Option = {
  value: string;
  label?: string;
  type?: "boolean" | "number";
};

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function fieldsOf(services: unknown, action: string) {
  const fields = new Map<string, Record<string, unknown>>();
  const metadata = actionMetadata(services, action);
  if (!metadata || !mapping(metadata.fields)) return fields;

  // Home Assistant groups some fields visually. They remain peers in data.
  function add(group: Record<string, unknown>, grouped: boolean) {
    for (const [id, field] of Object.entries(group)) {
      if (!mapping(field)) continue;
      if ("fields" in field) {
        if (!grouped && mapping(field.fields)) add(field.fields, true);
      } else if (/^[a-z0-9_]+$/.test(id)) fields.set(id, field);
    }
  }
  add(metadata.fields, false);
  return fields;
}

function selectorDetail(selector: unknown) {
  if (!mapping(selector)) return "";
  const [kind, settings] = Object.entries(selector)[0] ?? [];
  if (kind !== "number" || !mapping(settings)) return kind;
  const { min, max, unit_of_measurement } = settings;
  const range =
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    Math.abs(Number(max)) <= Number.MAX_SAFE_INTEGER
      ? `${min}–${max}`
      : "";
  return [kind, range, text(unit_of_measurement)].filter(Boolean).join(" ");
}

export function fieldSuggestions(
  services: unknown,
  action: string,
  existing: string[],
): Field[] {
  const used = new Set(existing);
  const fields: Field[] = [];
  for (const [id, field] of fieldsOf(services, action)) {
    if (used.has(id)) continue;
    const item: Field = { id, required: field.required === true };
    const detail = [text(field.name), selectorDetail(field.selector)]
      .filter(Boolean)
      .join(" · ");
    if (detail) item.detail = detail;
    if (text(field.description)) item.description = text(field.description);
    if (
      id === "entity_id" ||
      (mapping(field.selector) && "entity" in field.selector) ||
      selectorOptions(field.selector).length
    )
      item.suggestValues = true;
    fields.push(item);
  }
  return fields.sort((a, b) => Number(b.required) - Number(a.required));
}

export function optionSuggestions(
  services: unknown,
  action: string,
  field: string,
): Option[] {
  return selectorOptions(fieldsOf(services, action).get(field)?.selector);
}

function selectorOptions(selector: unknown): Option[] {
  if (!mapping(selector)) return [];
  const { select, constant } = selector;
  let choices: unknown[];
  if ("boolean" in selector) choices = [true, false];
  else if (mapping(constant)) choices = [constant];
  else if (mapping(select) && !select.multiple && Array.isArray(select.options))
    choices = select.options;
  else return [];

  const options: Option[] = [];
  for (const choice of choices) {
    const value = mapping(choice) ? choice.value : choice;
    const item: Option = { value: "" };
    if (typeof value === "string") item.value = value;
    else if (typeof value === "boolean" || Number.isFinite(value)) {
      item.value = String(value);
      item.type = typeof value === "boolean" ? "boolean" : "number";
    } else continue;
    if (mapping(choice) && text(choice.label)) item.label = text(choice.label);
    options.push(item);
  }
  return options;
}
