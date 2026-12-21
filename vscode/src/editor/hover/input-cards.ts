import { t } from "../../i18n.ts";
import { directScript } from "../scripts/identities.ts";
import { mapping } from "../../protocol/values.ts";
import { safeFormDefault } from "../completion/action-example.ts";
import { fieldMatch } from "../targets/entity-filter.ts";
import {
  fieldKey,
  optionItem,
  type Suggestion,
} from "../completion/completion-items.ts";
import { type Entity, entityDomains } from "../home/entities.ts";
import type { InputField, InputFields } from "../validation/input-schema.ts";
import {
  fieldDetail,
  fieldExample,
  selectorOptions,
  type Field,
} from "../completion/action-fields.ts";
import { compact, type HoverCard } from "./hover-card.ts";

const docs = {
  action: "/docs/automation/action/",
  trigger: "/docs/automation/trigger/",
  condition: "/docs/automation/condition/",
};
type Kind = keyof typeof docs;
type Metadata = Record<string, unknown>;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function summary(values: string[]) {
  const rest = values.length - 4;
  return values.slice(0, 4).join(", ") + (rest > 0 ? " +" + rest : "");
}

type ActionContext = {
  metadata: Map<string, Metadata>;
  schema: InputFields;
  entity?: Entity;
};

function actionOptions(
  action: string,
  fields: Field[],
  context: ActionContext,
) {
  const { metadata, schema, entity } = context;
  const supported: string[] = [];
  const other: string[] = [];
  let example: string | undefined;
  // Fields arrive required first. Never demonstrate a filtered input when
  // we cannot verify it against the selected device.
  for (const field of fields) {
    const meta = metadata.get(field.id);
    const filter = meta?.filter;
    const match = entity && filter ? fieldMatch(filter, entity) : "unknown";
    if (!field.required && match !== "no") {
      if (match === "yes") supported.push(field.id);
      else other.push(field.id);
    }
    if (example || (filter !== undefined && match !== "yes")) continue;
    // A verified percentage slider has a useful example even when the
    // integration supplies none. Apply the same selector and privacy checks.
    const number = mapping(meta?.selector) ? meta.selector.number : undefined;
    const sample =
      match === "yes" &&
      meta?.example === undefined &&
      mapping(number) &&
      number.unit_of_measurement === "%" &&
      number.min === 0 &&
      number.max === 100
        ? { ...meta, example: 75 }
        : meta;
    const value = fieldExample(action, field.id, sample, schema.get(field.id));
    if (value === undefined) continue;
    const yaml = fieldKey(field.id) + ": " + JSON.stringify(value);
    if (compact(yaml, 80) === yaml) example = yaml;
  }
  return { supported, other, example };
}

export function operationCard(
  kind: Kind,
  id: string,
  meta: Metadata | undefined,
  fields: Field[],
  context?: ActionContext,
): HoverCard {
  const title = text(meta?.name) || id;
  const facts = [];
  if (kind === "action") {
    if (id === "script.turn_on")
      facts.push({
        label: t("Execution"),
        value: t(
          "Starts in the background. Later steps continue without a result.",
        ),
      });
    else if (directScript(id))
      facts.push({
        label: t("Execution"),
        value: t("Waits for the script. Errors propagate to the caller."),
      });
    if (mapping(meta?.response))
      facts.push({
        label: t("Response"),
        value:
          meta.response.optional === false
            ? t("Requires response_variable")
            : t("Capture with response_variable if needed"),
      });
  }
  const entity = context?.entity;
  if (entity) {
    const unit = ["unknown", "unavailable"].includes(entity.state)
      ? undefined
      : entity.unit;
    const state = [entity.state || t("(empty)"), unit]
      .filter(Boolean)
      .join(" ");
    facts.push({
      label: t("Target now"),
      value: `${entity.name || entity.id} · ${state}`,
    });
  } else {
    const domains = entityDomains(meta?.target);
    if (domains)
      facts.push({ label: t("Target domains"), value: summary(domains) });
  }
  const required = fields
    .filter((field) => field.required)
    .map((field) => field.id);
  if (required.length) {
    // The compact hover shows at most three facts.
    const fact = { label: t("Required"), value: summary(required) };
    if (context && facts.length >= 2) facts.unshift(fact);
    else facts.push(fact);
  }
  const options = context && actionOptions(id, fields, context);
  if (options?.example)
    facts.push({ label: t("Example"), value: options.example });
  if (options?.supported.length)
    facts.push({
      label: t("Supported by target"),
      value: summary(options.supported),
    });
  const other =
    options?.other ??
    fields.filter((field) => !field.required).map((field) => field.id);
  if (other.length)
    facts.push({ label: t("Other fields"), value: summary(other) });
  return {
    kind,
    title,
    id: title === id ? undefined : id,
    description: text(meta?.description) || undefined,
    facts,
    docs: docs[kind],
  };
}

export function inputCard(
  kind: Kind,
  id: string,
  meta?: Metadata,
  input?: InputField,
  value?: string,
): HoverCard {
  const title = text(meta?.name) || id;
  const facts = [];
  const detail = fieldDetail(meta?.selector, input);
  if (detail) facts.push({ label: t("Input"), value: detail });
  const initial = safeFormDefault(id, meta, input);
  if (initial !== undefined)
    facts.push({ label: t("Form default"), value: initial });
  const options = selectorOptions(meta?.selector, input);
  if (options.length)
    facts.push({
      kind: "choices" as const,
      label: t("Choices"),
      value: summary(options.map((option) => option.value)),
    });
  const label = options.find((option) => option.value === value)?.label;
  return {
    kind: value === undefined ? "field" : "option",
    title,
    value:
      label ||
      value ||
      (meta?.required === true || input?.required ? t("Required") : undefined),
    id: title === id ? undefined : id,
    description: text(meta?.description) || undefined,
    facts,
    docs: docs[kind],
  };
}

// Only identify literal choices and numbers. Free text can contain
// template expressions with their own hover providers.
export function inputValue(
  kind: Kind,
  id: string,
  meta: Metadata | undefined,
  input: InputField | undefined,
  value: string,
): Suggestion | undefined {
  const selector = meta?.selector;
  const option = selectorOptions(selector, input).find(
    (option) => option.value === value,
  );
  if (!option) {
    const numeric =
      input?.type === "number" ||
      input?.type === "integer" ||
      (mapping(selector) && mapping(selector.number));
    if (
      !numeric ||
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ||
      !Number.isFinite(Number(value))
    )
      return;
  }
  return {
    ...optionItem(option ?? { value, type: "number" }, ""),
    card: inputCard(kind, id, meta, input, value),
  };
}
