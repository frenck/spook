import { directScript } from "../scripts/identities.ts";
import { mapping } from "../../protocol/values.ts";
import { safeFormDefault } from "../completion/action-example.ts";
import { optionItem, type Suggestion } from "../completion/completion-items.ts";
import { entityDomains } from "../home/entities.ts";
import type { InputField } from "../validation/input-schema.ts";
import {
  fieldDetail,
  selectorOptions,
  type Field,
} from "../completion/action-fields.ts";
import type { HoverCard } from "./hover-card.ts";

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

export function operationCard(
  kind: Kind,
  id: string,
  meta: Metadata | undefined,
  fields: Field[],
): HoverCard {
  const title = text(meta?.name) || id;
  const facts = [];
  if (kind === "action") {
    if (id === "script.turn_on")
      facts.push({
        label: "Execution",
        value:
          "Starts in the background. Later steps continue without a result.",
      });
    else if (directScript(id))
      facts.push({
        label: "Execution",
        value: "Waits for the script. Errors propagate to the caller.",
      });
    if (mapping(meta?.response))
      facts.push({
        label: "Response",
        value:
          meta.response.optional === false
            ? "Requires response_variable"
            : "Capture with response_variable if needed",
      });
  }
  const domains = entityDomains(meta?.target);
  if (domains) facts.push({ label: "Target domains", value: summary(domains) });
  for (const required of [true, false]) {
    const keys = fields
      .filter((field) => field.required === required)
      .map((field) => field.id);
    if (keys.length)
      facts.push({
        label: required ? "Required" : "Other fields",
        value: summary(keys),
      });
  }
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
  if (detail) facts.push({ label: "Input", value: detail });
  const initial = safeFormDefault(id, meta, input);
  if (initial !== undefined)
    facts.push({ label: "Form default", value: initial });
  const options = selectorOptions(meta?.selector, input);
  if (options.length)
    facts.push({
      label: "Choices",
      value: summary(options.map((option) => option.value)),
    });
  const label = options.find((option) => option.value === value)?.label;
  return {
    kind: value === undefined ? "field" : "option",
    title,
    value:
      label ||
      value ||
      (meta?.required === true || input?.required ? "Required" : undefined),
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
