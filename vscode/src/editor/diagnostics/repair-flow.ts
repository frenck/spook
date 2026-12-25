import { t } from "../../i18n.ts";
import type { RepairRequest } from "../../protocol/repair-flow.ts";
import { mapping } from "../../protocol/values.ts";
import {
  fill,
  placeholders,
  type Repair,
  repairTargets,
} from "./diagnostics-model.ts";
import { redact } from "./redaction.ts";

type Option = { value: string; label: string };
export type Field = {
  key: string;
  label: string;
  help?: string;
  required: boolean;
  type: "select" | "text" | "number" | "checkbox";
  options?: Option[];
  initial?: unknown;
  min?: number;
  max?: number;
  step?: number;
};
export type RepairStep = {
  title?: string;
  description?: string;
  errors?: string[];
  submit?: string;
  fields?: Field[];
  finished?: boolean;
  // Finished, and not because it was called off.
  done?: boolean;
  fallback?: boolean;
};
type Target = NonNullable<ReturnType<typeof repairTargets.get>>;

type Translate = (key: string) => string | undefined;

// Home Assistant takes a value, a value with a label, or both in a mapping.
function optionOf(entry: unknown): Option | undefined {
  let value = entry;
  let label = entry;
  if (Array.isArray(entry)) [value, label] = entry as unknown[];
  else if (mapping(entry)) ({ value, label } = entry);
  if (typeof value !== "string" || !value || typeof label !== "string") return;
  return { value, label: redact(label) };
}

function fieldOf(raw: unknown, translate: Translate): Field | undefined {
  if (
    !mapping(raw) ||
    typeof raw.name !== "string" ||
    !/^\w{1,100}$/.test(raw.name)
  )
    return;
  const key = raw.name;
  if (
    /password|passphrase|secret|token|credential|api_key/i.test(key) ||
    ["__proto__", "constructor", "prototype"].includes(key)
  )
    return;
  const label = translate("data." + key) ?? key.replaceAll("_", " ");
  const common = {
    key,
    label,
    help: translate("data_description." + key),
    required: raw.required === true,
    initial: raw.default ?? raw.suggested_value,
  };
  const selector = mapping(raw.selector) ? raw.selector : {};
  if (raw.type === "boolean" || "boolean" in selector)
    return { ...common, type: "checkbox" };
  if (raw.type === "string" || "text" in selector) {
    if (
      mapping(selector.text) &&
      (selector.text.multiple || selector.text.type === "password")
    )
      return;
    return { ...common, type: "text" };
  }
  if (raw.type === "integer" || raw.type === "float" || "number" in selector) {
    const bounds = mapping(selector.number) ? selector.number : raw;
    const number = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) ? v : undefined;
    return {
      ...common,
      type: "number",
      min: number(bounds.min),
      max: number(bounds.max),
      step: raw.type === "integer" ? 1 : number(bounds.step),
    };
  }
  const select = mapping(selector.select) ? selector.select : raw;
  if (
    select.multiple ||
    select.custom_value ||
    !Array.isArray(select.options) ||
    !select.options.length ||
    select.options.length > 200
  )
    return;
  const options: Option[] = [];
  for (const entry of select.options) {
    const option = optionOf(entry);
    if (!option) return;
    options.push(option);
  }
  return { ...common, type: "select", options };
}

// A part of the key of a translation. Nothing has a key with an empty part.
function keyPart(value: unknown) {
  return typeof value === "string" ? value : "";
}

function describeEnd(
  data: Record<string, unknown>,
  translate: Translate,
): RepairStep | undefined {
  const done = data.type === "create_entry";
  const description = translate(
    done
      ? "create_entry." + keyPart(data.description ?? "default")
      : "abort." + keyPart(data.reason),
  );
  if (data.next_flow_id || data.next_flow || (!done && !description)) return;
  return {
    finished: true,
    done,
    description: description ?? t("Repair completed."),
  };
}

function menuFields(
  choices: unknown[],
  label: string,
  translate: Translate,
): Field[] | undefined {
  const options: Option[] = [];
  for (const value of choices) {
    if (typeof value !== "string") return;
    const choice = translate("menu_options." + value);
    if (!choice) return;
    options.push({ label: choice, value });
  }
  return [
    { key: "next_step_id", label, type: "select", options, required: true },
  ];
}

function formFields(schema: unknown[], translate: Translate) {
  const fields: Field[] = [];
  for (const raw of schema) {
    const field = fieldOf(raw, translate);
    if (!field || fields.some((other) => other.key === field.key)) return;
    fields.push(field);
  }
  return fields;
}

// What the page shows for an answer of the repair. Nothing when there is a part
// in it that the page cannot show: then it goes on in Home Assistant.
function describe(
  data: Record<string, unknown>,
  target: Target,
): RepairStep | undefined {
  const values = {
    ...target.values,
    ...placeholders(data.description_placeholders),
  };
  function translate(key: string) {
    const value = target.translations[target.prefix + key];
    return typeof value === "string" ? redact(fill(value, values)) : undefined;
  }
  if (data.type === "abort" || data.type === "create_entry")
    return describeEnd(data, translate);

  const step = (key: string) =>
    translate("step." + keyPart(data.step_id) + "." + key);
  const title = step("title");
  const description = step("description");
  const submit = step("submit");
  const errors: string[] = [];
  if (mapping(data.errors))
    for (const reason of Object.values(data.errors)) {
      const message = translate("error." + keyPart(reason));
      if (!message) return;
      errors.push(message);
    }

  const { menu_options: choices, data_schema: schema } = data;
  let fields: Field[] | undefined;
  if (data.type === "menu" && Array.isArray(choices) && choices.length)
    fields = menuFields(choices, title ?? t("Repair"), step);
  else if (
    data.type === "form" &&
    Array.isArray(schema) &&
    schema.length <= 30 &&
    !data.preview &&
    // A form that does not say what it is about needs at least a field.
    (description || submit || (title && schema.length))
  )
    fields = formFields(schema, step);
  if (!fields) return;
  return { title, description, errors, fields, submit: submit ?? t("Submit") };
}

// The webview sends positional values only. Keep the handler, flow ID and
// schema in the extension and derive each POST from the last returned step.
export function answers(fields: Field[], values: unknown) {
  if (!Array.isArray(values) || values.length !== fields.length) throw Error();
  const given: unknown[] = values;
  const result: Record<string, unknown> = {};
  fields.forEach((field, index) => {
    const value = given[index];
    if (field.type === "checkbox") {
      if (typeof value !== "boolean") throw Error();
      result[field.key] = value;
      return;
    }
    if (typeof value !== "string" || value.length > 8192) throw Error();
    if (!value) {
      if (field.required) throw Error();
      return;
    }
    if (
      field.type === "select" &&
      !field.options?.some((o) => o.value === value)
    )
      throw Error();
    if (field.type === "number") {
      const n = Number(value);
      if (
        !value.trim() ||
        !Number.isFinite(n) ||
        n < (field.min ?? -Infinity) ||
        n > (field.max ?? Infinity) ||
        (field.step === 1 && !Number.isInteger(n))
      )
        throw Error();
      result[field.key] = n;
    } else result[field.key] = value;
  });
  return result;
}

export function repairFlow(repair: Repair, request: RepairRequest) {
  const target = repairTargets.get(repair);
  if (!target) return;
  const { domain, issueId } = target;
  const controller = new AbortController();
  let id: string | undefined;
  let step: RepairStep | undefined;
  let busy = false;
  function cancel() {
    controller.abort();
    // This repair is over here, whether Home Assistant hears of it or not.
    if (id)
      void request(id, undefined, AbortSignal.timeout(5000)).catch(() => {});
    id = undefined;
  }
  return {
    cancel,
    async advance(values?: unknown) {
      if (busy || controller.signal.aborted || step?.finished) return;
      busy = true;
      try {
        const input = id
          ? answers(step?.fields ?? [], values)
          : { handler: domain, issue_id: issueId };
        const data = await request(id, input, controller.signal);
        if (
          !mapping(data) ||
          data.handler !== domain ||
          typeof data.flow_id !== "string" ||
          (id && id !== data.flow_id)
        )
          throw Error();
        id =
          data.type === "abort" || data.type === "create_entry"
            ? undefined
            : data.flow_id;
        if (controller.signal.aborted) {
          cancel();
          return;
        }
        step = describe(data, target);
        if (!step) throw Error();
        return step;
      } catch {
        cancel();
        return { fallback: true } as RepairStep;
      } finally {
        busy = false;
      }
    },
  };
}
