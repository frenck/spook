import {
  fieldSuggestions,
  optionSuggestions,
  type Option,
} from "./action-fields.ts";
import type { Context } from "./action-position.ts";
import { isEntityField, targetDomains, type Entity } from "./entities.ts";
import type { HomeData } from "./home-data.ts";

type Suggestion = {
  kind: "entity" | "action" | "field" | "option";
  label: string;
  detail?: string;
  description?: string;
  insertText?: string;
  required?: boolean;
  suggestValues?: boolean;
  replaceQuotes?: boolean;
};

function entityDetail({ name, state, unit }: Entity) {
  return [name, [state, unit].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(" · ");
}

export async function describe(data: HomeData, context: Context, id: string) {
  if (context.kind === "action") {
    const { actions, services } = await data.actions();
    const action = actions.find((action) => action.id === id);
    if (!action) return;
    const required = fieldSuggestions(services, id, [], await data.schema(id))
      .filter((field) => field.required)
      .map((field) => field.id);
    return {
      detail: action.name || id,
      description: [
        action.description,
        required.length ? "Required fields — " + required.join(", ") : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  }
  if (context.kind === "field") {
    return (await suggestions(data, context, "")).find(
      (item) => item.label === id,
    );
  }
  if (!id.includes(".")) return;
  if (
    context.kind === "option" &&
    !isEntityField(
      (await data.actions()).services,
      context.action,
      context.field,
    )
  )
    return;
  const entity = (await data.entities()).find((entity) => entity.id === id);
  if (entity) return { detail: entityDetail(entity), description: entity.id };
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

export async function suggestions(
  data: HomeData,
  context: Context,
  quote: string,
): Promise<Suggestion[]> {
  if (context.kind === "action") {
    const { actions } = await data.actions();
    return actions.map(({ id, name, description }) => ({
      kind: "action",
      label: id,
      detail: name,
      description,
    }));
  }
  const { action } = context;
  const [catalog, schema] = await Promise.all([
    action ? data.actions() : undefined,
    context.kind === "field" || context.kind === "option"
      ? data.schema(context.action)
      : undefined,
  ]);
  const services = catalog?.services;
  if (context.kind === "field") {
    return fieldSuggestions(
      services,
      context.action,
      context.existing,
      schema,
    ).map(({ id, required, detail, description, suggestValues }) => ({
      kind: "field",
      label: id,
      insertText: id + ": ",
      required,
      suggestValues,
      detail: [required && "Required", detail].filter(Boolean).join(" · "),
      description,
    }));
  }
  const field = context.kind === "option" ? context.field : undefined;
  if (
    context.kind === "option" &&
    !isEntityField(services, context.action, context.field)
  ) {
    return optionSuggestions(
      services,
      context.action,
      context.field,
      schema?.get(context.field),
    ).map((option) => ({
      kind: "option",
      label: option.value,
      detail: option.label,
      insertText: optionText(option, quote),
      replaceQuotes: !!option.type && (quote === "'" || quote === '"'),
    }));
  }
  const domains = action ? targetDomains(services, action, field) : undefined;
  const entities = await data.entities();
  return entities
    .filter(({ id }) => !domains || domains.includes(id.split(".")[0]))
    .map((entity) => ({
      kind: "entity",
      label: entity.id,
      detail: entityDetail(entity),
    }));
}
