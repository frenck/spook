import { t } from "../../i18n.ts";
import type { RepairRequest } from "../../protocol/repair-flow.ts";
import { mapping } from "../../protocol/values.ts";
import {
  fill,
  placeholders,
  repairTargets,
  type Repair,
} from "./diagnostics-model.ts";
import { redact } from "./redaction.ts";

type Field = {
  key: string;
  label: string;
  help?: string;
  required: boolean;
  type: "select" | "text" | "number" | "checkbox";
  options?: { value: string; label: string }[];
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

function fieldOf(
  raw: unknown,
  translate: (key: string) => string | undefined,
): Field | undefined {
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
  const options = [];
  for (const entry of select.options) {
    const [value, name] = Array.isArray(entry)
      ? entry
      : mapping(entry)
        ? [entry.value, entry.label]
        : [entry, entry];
    if (typeof value !== "string" || !value || typeof name !== "string") return;
    options.push({ value, label: redact(name) });
  }
  return { ...common, type: "select", options };
}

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
  if (data.type === "abort" || data.type === "create_entry") {
    const done = data.type === "create_entry";
    const description = translate(
      done
        ? "create_entry." + (data.description ?? "default")
        : "abort." + data.reason,
    );
    if (data.next_flow_id || data.next_flow || (!done && !description)) return;
    return {
      finished: true,
      done,
      description: description ?? t("Repair completed."),
    };
  }
  const step = (key: string) => translate("step." + data.step_id + "." + key);
  const title = step("title"),
    description = step("description");
  const errors: string[] = [];
  if (mapping(data.errors))
    for (const reason of Object.values(data.errors)) {
      const message = translate("error." + reason);
      if (!message) return;
      errors.push(message);
    }
  const fields: Field[] = [];
  if (
    data.type === "menu" &&
    Array.isArray(data.menu_options) &&
    data.menu_options.length
  ) {
    const options = [];
    for (const value of data.menu_options) {
      if (typeof value !== "string") return;
      const label = step("menu_options." + value);
      if (!label) return;
      options.push({ label, value });
    }
    fields.push({
      key: "next_step_id",
      label: title ?? t("Repair"),
      type: "select",
      options,
      required: true,
    });
  } else if (
    data.type === "form" &&
    Array.isArray(data.data_schema) &&
    data.data_schema.length <= 30 &&
    !data.preview
  ) {
    if (!description && !title && !step("submit")) return;
    if (data.data_schema.length === 0 && !description && !step("submit"))
      return;
    for (const raw of data.data_schema) {
      const field = fieldOf(raw, step);
      if (!field || fields.some((other) => other.key === field.key)) return;
      fields.push(field);
    }
  } else return;
  return {
    title,
    description,
    errors,
    fields,
    submit: step("submit") ?? t("Submit"),
  };
}

// The webview sends positional values only. Keep the handler, flow ID and
// schema in the extension and derive each POST from the last returned step.
export function answers(fields: Field[], values: unknown) {
  if (!Array.isArray(values) || values.length !== fields.length) throw Error();
  const result: Record<string, unknown> = {};
  fields.forEach((field, index) => {
    const value = values[index];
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
          ? answers(step!.fields!, values)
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
