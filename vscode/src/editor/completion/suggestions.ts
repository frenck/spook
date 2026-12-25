import { t } from "../../i18n.ts";
import {
  type DashboardReference,
  dashboardSuggestions,
} from "../dashboards/dashboard-suggestions.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import type { HomeData } from "../home/home-data.ts";
import { inputCard, inputValue, operationCard } from "../hover/input-cards.ts";
import { directScript } from "../scripts/identities.ts";
import type { TargetContext } from "../targets/target-position.ts";
import {
  targetItems,
  targetSuggestions,
} from "../targets/target-suggestions.ts";
import {
  fieldExample,
  fieldsOf,
  fieldSuggestions,
  optionSuggestions,
  selectorKind,
} from "./action-fields.ts";
import { actionTarget, type Context } from "./action-position.ts";
import { fieldItem, optionItem, type Suggestion } from "./completion-items.ts";
import { hasEntityOptions } from "./entity-options.ts";
import type { PlatformContext } from "./platform-position.ts";
import { platformSuggestions } from "./platform-suggestions.ts";
import {
  fieldSupport,
  selectedEntities,
  sharedOptions,
  type Source,
  targetFields,
  targetMetadata,
} from "./target-fields.ts";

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

// Fields in an unsaved script still show in the editor, but a call runs the
// saved script. The services already include the unsaved fields, so say so.
const unsavedNote =
  "Home Assistant uses the saved fields until the script is saved.";

function unsavedScript(
  draftScripts: ReadonlySet<string> | undefined,
  action: string,
) {
  return directScript(action) && draftScripts?.has(action) === true;
}

function unsavedFact() {
  return { label: t("Unsaved script"), value: t(unsavedNote) };
}

function unsavedField(item: Suggestion): Suggestion {
  return {
    ...item,
    detail: [t("Unsaved script"), item.detail].filter(Boolean).join(" · "),
    description: [t(unsavedNote), item.description]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export async function describe(
  data: HomeData,
  context: EditorContext,
  id: string,
  source?: Source,
) {
  if ("scriptEntity" in context && context.scriptEntity) {
    const action = (await data.scripts()).action(context.scriptEntity);
    if (!action) return undefined;
    context = { ...context, action };
  }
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
    const { actions, draftScripts, services } = await data.actions();
    const action = actions.find((action) => action.id === id);
    if (!action) return;
    const schema = await data.schema(id);
    const metadata = fieldsOf(services, id);
    const fields = fieldSuggestions(services, id, [], schema, metadata);
    const required = fields
      .filter((field) => field.required)
      .map((field) => field.id);
    const target = source && actionTarget(source.text, source.offset);
    const matches = target
      ? (await data.entities().catch(() => [])).filter(
          (item) => item.id === target,
        )
      : [];
    const card = operationCard(
      "action",
      id,
      actionMetadata(services, id),
      fields,
      {
        metadata,
        schema,
        entity: matches.length === 1 ? matches[0] : undefined,
      },
    );
    if (unsavedScript(draftScripts, id))
      card.facts = [unsavedFact(), ...(card.facts ?? [])];
    return {
      card,
      detail: action.name || id,
      description: [
        action.description,
        required.length ? t("Required fields — {0}", required.join(", ")) : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  }
  if (context.kind === "field" || context.kind === "option") {
    const { draftScripts, services } = await data.actions();
    const key = context.kind === "field" ? id : context.field;
    const fields = await targetMetadata(data, services, {
      action: context.action,
      source,
      key: context.kind === "field",
      field: key,
    });
    const metadata = fields.get(key);
    if (context.kind === "option") {
      const kind = selectorKind(metadata?.selector);
      if (kind) return (await targetItems(data, kind, "", undefined, id))[0];
    }
    const schema = await data.schema(context.action);
    if (context.kind === "option")
      return inputValue("action", key, metadata, schema.get(key), id);
    const field = fieldSuggestions(
      services,
      context.action,
      [],
      schema,
      fields,
    ).find((field) => field.id === key);
    if (!field) return;
    const card = inputCard("action", key, metadata, schema.get(key));
    const example = fieldExample(
      context.action,
      key,
      metadata,
      schema.get(key),
    );
    if (example !== undefined)
      card.facts?.push({ label: t("Example"), value: JSON.stringify(example) });
    if (source && (metadata?.filter || hasEntityOptions(context.action, key))) {
      const entities = await selectedEntities(
        data,
        source,
        context.action,
        true,
      );
      const support = fieldSupport(metadata?.filter, entities);
      if (support)
        card.facts?.push({ label: t("Target"), value: support.label });
      const choices = sharedOptions(context.action, key, entities);
      if (choices) {
        const preview = choices
          .slice(0, 5)
          .map((choice) => choice.value)
          .join(", ");
        card.facts = card.facts?.filter((fact) => fact.kind !== "choices");
        card.facts?.push({
          label: t("Target choices"),
          value: preview
            ? preview + (choices.length > 5 ? "…" : "")
            : t("No shared choices"),
        });
      }
    }
    if (unsavedScript(draftScripts, context.action))
      card.facts = [unsavedFact(), ...(card.facts ?? [])];
    return { ...fieldItem(field), card };
  }
  return (await targetItems(data, "entity", "", undefined, id))[0];
}

export async function suggestions(
  data: HomeData,
  context: EditorContext,
  quote: string,
  source?: Source,
): Promise<Suggestion[]> {
  if ("scriptEntity" in context && context.scriptEntity) {
    const action = (await data.scripts()).action(context.scriptEntity);
    if (!action) return [];
    context = { ...context, action };
  }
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
    const metadata = await targetMetadata(data, services, {
      action: context.action,
      source: context.existing.includes("value") ? undefined : source,
      key: true,
    });
    const fields = fieldSuggestions(
      services,
      context.action,
      context.existing,
      schema,
      metadata,
    );
    const items = await targetFields(
      data,
      source,
      context.action,
      fields,
      metadata,
    );
    return unsavedScript(catalog?.draftScripts, context.action)
      ? items.map(unsavedField)
      : items;
  }
  if (context.kind === "option") {
    const selector = fieldsOf(services, context.action).get(
      context.field,
    )?.selector;
    const kind = selectorKind(selector);
    if (kind) return targetItems(data, kind, quote, selector);
    if (source && hasEntityOptions(context.action, context.field)) {
      const entities = await selectedEntities(
        data,
        source,
        context.action,
        false,
      );
      const choices = sharedOptions(context.action, context.field, entities);
      if (choices) return choices.map((option) => optionItem(option, quote));
    }
    return optionSuggestions(
      services,
      context.action,
      context.field,
      schema?.get(context.field),
    ).map((option) => optionItem(option, quote));
  }
  const target = context.domain
    ? { entity: { domain: context.domain } }
    : action
      ? actionMetadata(services, action)?.target
      : undefined;
  const items = await targetItems(data, "entity", quote, target);
  return context.existing?.length
    ? items.filter((item) => !context.existing?.includes(item.label))
    : items;
}
