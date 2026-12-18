import { fieldSuggestions, optionSuggestions } from "./action-fields.ts";
import type { Context } from "./action-position.ts";
import { isEntityField, targetDomains } from "./entities.ts";
import type { HomeData } from "./home-data.ts";
import {
  entityDetail,
  entityItems,
  fieldItem,
  optionItem,
  type Suggestion,
} from "./completion-items.ts";
import type { PlatformContext } from "./platform-position.ts";
import { platformSuggestions } from "./platform-suggestions.ts";

export async function describe(
  data: HomeData,
  context: Context | PlatformContext,
  id: string,
) {
  if ("scope" in context) {
    return (await platformSuggestions(data, context, "", id)).find(
      (item) => item.label === id,
    );
  }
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

export async function suggestions(
  data: HomeData,
  context: Context | PlatformContext,
  quote: string,
): Promise<Suggestion[]> {
  if ("scope" in context) return platformSuggestions(data, context, quote);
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
    ).map(fieldItem);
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
    ).map((option) => optionItem(option, quote));
  }
  const domains = action ? targetDomains(services, action, field) : undefined;
  return entityItems(await data.entities(), domains);
}
