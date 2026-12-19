import {
  fieldSuggestions,
  fieldsOf,
  selectorKind,
  optionSuggestions,
} from "./action-fields.ts";
import {
  dashboardSuggestions,
  type DashboardReference,
} from "../dashboards/dashboard-suggestions.ts";
import type { Context } from "./action-position.ts";
import { targetDomains } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { fieldItem, optionItem, type Suggestion } from "./completion-items.ts";
import type { PlatformContext } from "./platform-position.ts";
import { platformSuggestions } from "./platform-suggestions.ts";

import type { TargetContext } from "../targets/target-position.ts";
import {
  targetItems,
  targetSuggestions,
} from "../targets/target-suggestions.ts";

type EditorContext =
  Context | PlatformContext | TargetContext | DashboardReference;

function isDashboardReference(
  context: EditorContext,
): context is DashboardReference {
  return (
    context.kind === "navigation" ||
    context.kind === "theme" ||
    context.kind === "registry"
  );
}

export async function describe(
  data: HomeData,
  context: EditorContext,
  id: string,
) {
  if (isDashboardReference(context))
    return (await dashboardSuggestions(data, context, "", id))[0];
  if ("exclude" in context)
    return (await targetSuggestions(data, context, "", id)).find(
      (item) => item.label === id,
    );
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
  if (context.kind === "option") {
    const { services } = await data.actions();
    const kind = selectorKind(
      fieldsOf(services, context.action).get(context.field)?.selector,
    );
    if (!kind) return;
    return (await targetItems(data, kind, "", undefined, id))[0];
  }
  return (await targetItems(data, "entity", "", undefined, id))[0];
}

export async function suggestions(
  data: HomeData,
  context: EditorContext,
  quote: string,
): Promise<Suggestion[]> {
  if (isDashboardReference(context))
    return dashboardSuggestions(data, context, quote);
  if ("exclude" in context) return targetSuggestions(data, context, quote);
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
  if (context.kind === "option") {
    const kind = selectorKind(
      fieldsOf(services, context.action).get(context.field)?.selector,
    );
    if (kind)
      return targetItems(
        data,
        kind,
        quote,
        targetDomains(services, context.action, context.field),
      );
    return optionSuggestions(
      services,
      context.action,
      context.field,
      schema?.get(context.field),
    ).map((option) => optionItem(option, quote));
  }
  const domains = action ? targetDomains(services, action) : undefined;
  return targetItems(data, "entity", quote, domains);
}
