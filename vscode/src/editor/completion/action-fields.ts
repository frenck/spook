import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import { directScript } from "../scripts/identities.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import {
  excludedFields,
  type InputField,
  type InputFields,
  inputHint,
  inputKey,
} from "../validation/input-schema.ts";
import { safeActionExample, safeFormDefault } from "./action-example.ts";
import { durationUnits } from "./duration-options.ts";
import { hasEntityOptions } from "./entity-options.ts";

export type Field = {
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

export function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function fieldsOf(services: unknown, action: string) {
  const fields = new Map<string, Record<string, unknown>>();
  const metadata = actionMetadata(services, action);
  if (!metadata) return fields;
  // Home Assistant accepts this mapping even when get_services omits it.
  if (action === "script.turn_on")
    fields.set("variables", {
      name: t("Script inputs"),
      description: t(
        "Pass values to the script without waiting for it to finish. Select one script to see its input names.",
      ),
    });
  if (!mapping(metadata.fields)) return fields;

  // Script input names are case-sensitive variables, not service slugs.
  const identifier = directScript(action) ? /^[a-z0-9_]+$/i : /^[a-z0-9_]+$/;
  // Home Assistant groups some fields visually. They remain peers in data.
  function add(group: Record<string, unknown>, grouped: boolean) {
    for (const [id, field] of Object.entries(group)) {
      if (!mapping(field)) continue;
      if ("fields" in field) {
        if (!grouped && mapping(field.fields)) add(field.fields, true);
      } else if (identifier.test(id)) fields.set(id, field);
    }
  }
  add(metadata.fields, false);
  return fields;
}

// Classic triggers and conditions place fields directly on the row. The ones of
// an integration have separate options and target mappings.
export function platformInputFields(meta: Record<string, unknown> | undefined) {
  const fields = new Map<string, Record<string, unknown>>();
  if (!mapping(meta?.fields)) return fields;
  for (const [id, field] of Object.entries(meta.fields))
    if (/^[a-z_][a-z0-9_]*$/.test(id) && mapping(field)) fields.set(id, field);
  return fields;
}

// Home Assistant uses signed 64-bit extremes for unbounded controls. Keep
// the useful side of the range without rounding the other end in JavaScript.
function limit(value: unknown) {
  return typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER
    ? value
    : undefined;
}

function numberDetail(settings: Record<string, unknown>, input?: InputField) {
  const minimum = limit(settings.min) ?? limit(input?.minimum);
  const maximum = limit(settings.max) ?? limit(input?.maximum);
  const type = input?.type === "integer" ? "integer" : "number";
  const range =
    minimum !== undefined && maximum !== undefined && minimum > maximum
      ? type
      : inputHint({ required: false, type, minimum, maximum });
  const unit = trimmed(settings.unit_of_measurement);
  const step = limit(settings.step);
  // A step controls the selector, not validation of typed YAML.
  return [
    [range, unit].filter(Boolean).join(" "),
    step !== undefined && step > 0 && t("step {0}", step),
  ]
    .filter(Boolean)
    .join(" · ");
}

// Entity services validate target selectors alongside data on the server.
export const reservedActionFields = new Set([
  "metadata",
  "exclude",
  "entity_id",
  "device_id",
  "area_id",
  "floor_id",
  "label_id",
]);

export function fieldDetail(selector: unknown, input?: InputField) {
  const [kind, value] = mapping(selector)
    ? (Object.entries(selector)[0] ?? [])
    : [];
  const settings = mapping(value) ? value : {};
  if (kind === "number") return numberDetail(settings, input);
  if (kind === "color_temp")
    return numberDetail(
      {
        min: settings.min ?? settings.min_mireds,
        max: settings.max ?? settings.max_mireds,
        unit_of_measurement: settings.unit === "kelvin" ? "K" : "mired",
      },
      input,
    );
  if (kind === "duration") {
    const units = durationUnits(selector);
    return units.length
      ? t("duration mapping · {0}", units.join(", "))
      : t("duration mapping");
  }
  const hint = input && inputHint(input);
  if (!hint || hint === kind) return kind ?? "";
  if (!kind || kind === input.type) return hint;
  return kind + " · " + hint;
}

export function fieldSuggestions(
  services: unknown,
  action: string,
  existing: string[],
  schema: InputFields = new Map(),
  metadata = fieldsOf(services, action),
): Field[] {
  const fields = inputSuggestions(
    metadata,
    existing,
    schema,
    reservedActionFields,
  );
  for (const field of fields) {
    const meta = metadata.get(field.id);
    const input = schema.get(field.id);
    const value = fieldExample(action, field.id, meta, input);
    const initial = safeFormDefault(field.id, meta, input);
    if (initial === undefined && value === undefined) continue;
    field.description = [
      field.description,
      initial !== undefined && t("Form default: {0}", initial),
      value !== undefined && t("Example: {0}", JSON.stringify(value)),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (value !== undefined) field.suggestValues = true;
  }
  return fields;
}

export function numberValue(action: string, field: string) {
  return (
    field === "value" &&
    (action === "number.set_value" || action === "input_number.set_value")
  );
}

export function fieldExample(
  action: string,
  id: string,
  field?: Record<string, unknown>,
  input?: InputField,
) {
  if (!field || hasEntityOptions(action, id) || id === "entity_id") return;
  // The generic number.set_value example may exceed the device's limits.
  if (numberValue(action, id)) return;
  return safeActionExample(id, field, input);
}

export function selectorKind(selector: unknown): TargetKind | undefined {
  if (!mapping(selector)) return;
  for (const kind of ["entity", "device", "area", "floor", "label"] as const)
    if (Object.hasOwn(selector, kind)) return kind;
}

// Typed without showing it, and never shown later.
export function isPassword(selector: unknown) {
  return (
    mapping(selector) &&
    mapping(selector.text) &&
    selector.text.type === "password"
  );
}

export function inputSuggestions(
  metadata: ReadonlyMap<string, Record<string, unknown>>,
  existing: string[],
  schema: InputFields,
  omitted?: Set<string>,
): Field[] {
  const known = new Map(metadata);
  const used = new Set(existing);
  const excluded = excludedFields(schema, used);
  const fields: Field[] = [];
  for (const id of schema.keys()) {
    if (!known.has(id) && !omitted?.has(id) && inputKey(id)) known.set(id, {});
  }
  for (const [id, field] of known) {
    const input = schema.get(id);
    if (used.has(id) || excluded.has(id)) continue;
    const item: Field = {
      id,
      // Form controls such as switch.turned_on's behavior are mandatory in
      // the visual editor even when the YAML schema supplies a default.
      required:
        input?.required === true ||
        (field.required === true &&
          !(input && Object.hasOwn(field, "default"))),
    };
    const detail = [trimmed(field.name), fieldDetail(field.selector, input)]
      .filter(Boolean)
      .join(" · ");
    if (detail) item.detail = detail;
    if (trimmed(field.description))
      item.description = trimmed(field.description);
    if (
      id === "entity_id" ||
      selectorKind(field.selector) ||
      selectorOptions(field.selector, input).length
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
  input?: InputField,
): Option[] {
  const meta = fieldsOf(services, action).get(field);
  const choices = selectorOptions(meta?.selector, input);
  const value = fieldExample(action, field, meta, input);
  if (value === undefined) return choices;
  if (choices.length) {
    const choice = choices.find(
      (item) =>
        item.value === String(value) &&
        (item.type ?? "string") === typeof value,
    );
    if (choice)
      choice.label = choice.label
        ? choice.label + " · " + t("Example")
        : t("Example");
    return choices;
  }
  const example: Option = { value: String(value), label: t("Example") };
  if (typeof value !== "string")
    example.type = typeof value === "boolean" ? "boolean" : "number";
  return [example];
}

export function selectorOptions(value: unknown, input?: InputField): Option[] {
  const selector = mapping(value) ? value : {};
  const { select, constant } = selector;
  let choices: unknown[];
  if ("boolean" in selector) choices = [true, false];
  else if (mapping(constant)) choices = [constant];
  else if (mapping(select) && !select.multiple && Array.isArray(select.options))
    choices = select.options;
  else if (mapping(select) && select.multiple) return [];
  else if (input?.enum?.length) choices = input.enum;
  else if (input?.type === "boolean") choices = [true, false];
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
    if (mapping(choice) && trimmed(choice.label))
      item.label = trimmed(choice.label);
    options.push(item);
  }
  return options;
}
