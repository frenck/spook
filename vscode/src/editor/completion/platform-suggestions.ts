import { t } from "../../i18n.ts";
import { deviceOptions } from "./platform-device.ts";
import { inputCard, inputValue, operationCard } from "../hover/input-cards.ts";
import { noteHelp } from "../hover/structure-hover.ts";
import { triggerOptions } from "../automations/trigger-groups.ts";
import { targetItems } from "../targets/target-suggestions.ts";
import { mapping } from "../../protocol/values.ts";
import {
  inputSuggestions,
  selectorKind,
  selectorOptions,
  type Field,
} from "./action-fields.ts";
import {
  fieldItem,
  mappingItem,
  optionItem,
  type Suggestion,
} from "./completion-items.ts";
import { stateSuggestions } from "../home/state-suggestions.ts";
import type { HomeData } from "../home/home-data.ts";
import type { PlatformContext } from "./platform-position.ts";

type Metadata = Record<string, unknown>;

// Classic platforms place fields directly on the row. Integration platforms
// have separate options and target mappings.
function fields(meta: Metadata) {
  const values = new Map<string, Metadata>();
  if (mapping(meta.fields))
    for (const [name, field] of Object.entries(meta.fields))
      if (/^[a-z_][a-z0-9_]*$/.test(name) && mapping(field))
        values.set(name, field);
  return values;
}

// Home Assistant has no words of its own for this key.
function described(field: Field): Field {
  if (field.id !== "note" || field.description) return field;
  return { ...field, description: noteHelp() };
}

function platformItem(id: string, meta: Metadata, scope: string): Suggestion {
  const names = [...fields(meta).keys()];
  return {
    kind: "action",
    label: id,
    detail:
      typeof meta.name === "string"
        ? meta.name
        : scope === "trigger"
          ? t("Trigger")
          : t("Condition"),
    description:
      typeof meta.description === "string"
        ? meta.description
        : names.length
          ? t("Options — {0}", names.join(", "))
          : undefined,
  };
}

async function stateOptions(
  data: HomeData,
  context: Extract<PlatformContext, { kind: "option" }>,
  quote: string,
) {
  const { field, entityIds, existing } = context;
  if (!entityIds?.length) return [];
  const attribute = field === "attribute";
  if (
    !attribute &&
    (existing.includes("attribute") ||
      !["from", "to", "not_from", "not_to", "state"].includes(field))
  )
    return [];
  const ids = new Set(entityIds);
  const entities = (await data.entities()).filter((entity) =>
    ids.has(entity.id),
  );
  if (attribute) {
    const values = new Set(
      entities.flatMap((entity) => entity.attributeNames ?? []),
    );
    return [...values].map((value) => optionItem({ value }, quote));
  }
  return (await stateSuggestions(data, entities)).map(({ value, detail }) =>
    optionItem({ value, label: detail }, quote),
  );
}

function discriminators(scope: string) {
  return new Set(scope === "trigger" ? ["trigger", "platform"] : ["condition"]);
}

export async function platformSuggestions(
  data: HomeData,
  context: PlatformContext,
  quote: string,
  hover?: string,
): Promise<Suggestion[]> {
  const { scope, platform, section, existing } = context;
  if (context.kind === "platform") {
    const catalog = await data.platforms.catalog(scope);
    if (hover) {
      const entry = catalog.get(hover);
      if (!entry) return [];
      const item = platformItem(hover, entry, scope);
      const schema = await data.platforms.schema(scope, hover);
      const inputs = inputSuggestions(
        fields(entry),
        [],
        schema,
        hover.includes(".") ? undefined : discriminators(scope),
      );
      item.card = operationCard(scope, hover, entry, inputs);
      const required = inputs
        .filter((field) => field.required)
        .map((field) => field.id);
      if (required.length)
        item.description = t("Required fields — {0}", required.join(", "));
      return [item];
    }
    return [...catalog].map(([id, meta]) => platformItem(id, meta, scope));
  }

  if (
    !section &&
    platform === "device" &&
    context.kind === "option" &&
    !hover &&
    (context.field === "type" || context.field === "subtype")
  ) {
    if (!context.device) return [];
    const rows = await data.platforms.device(scope, context.device.device_id);
    return deviceOptions(rows, scope, context.device, context.field, quote);
  }
  const modern = platform.includes(".");
  const meta =
    modern || hover
      ? (await data.platforms.catalog(scope)).get(platform)
      : undefined;
  if (section === "target") {
    if (!modern || (meta && !mapping(meta.target))) return [];
    if (context.kind === "field")
      return existing.includes("entity_id")
        ? []
        : [
            fieldItem({
              id: "entity_id",
              required: false,
              suggestValues: true,
            }),
          ];
    if (context.kind === "option" && context.field === "entity_id")
      return targetItems(data, "entity", quote, meta?.target, hover);
    return [];
  }
  if (modern && !section) {
    if (context.kind !== "field") return [];
    const items: string[] = [];
    if (mapping(meta?.target)) items.push("target");
    if (
      fields(meta ?? {}).size ||
      (await data.platforms.schema(scope, platform)).size
    )
      items.push("options");
    const common = await data.platforms.base(scope);
    const outer = new Map(items.map((id) => [id, {}]));
    return inputSuggestions(outer, existing, common, discriminators(scope)).map(
      (field) => fieldItem(described(field)),
      mappingItem,
    );
  }
  if (!modern && section) return [];
  const metadata = fields(meta ?? {});
  if (context.kind === "option") {
    if (context.triggerIds)
      return hover ? [] : triggerOptions(context.triggerIds, quote);
    const selector = metadata.get(context.field)?.selector;
    if (platform === "zone" && context.field === "zone")
      return targetItems(
        data,
        "entity",
        quote,
        { entity: { domain: "zone" } },
        hover,
      );
    const kind =
      selectorKind(selector) ??
      (context.field === "entity_id"
        ? "entity"
        : platform === "device" && context.field === "device_id"
          ? "device"
          : undefined);
    if (kind) return targetItems(data, kind, quote, selector, hover);
    if (platform === "state" || platform === "numeric_state") {
      const items = await stateOptions(data, context, quote);
      if (items.length) return items;
    }
    const input = (await data.platforms.schema(scope, platform)).get(
      context.field,
    );
    if (hover) {
      const match = inputValue(
        scope,
        context.field,
        metadata.get(context.field),
        input,
        hover,
      );
      return match ? [match] : [];
    }
    return selectorOptions(selector, input).map((option) =>
      optionItem(option, quote),
    );
  }
  const schema = await data.platforms.schema(scope, platform);
  return inputSuggestions(
    metadata,
    existing,
    schema,
    modern ? undefined : discriminators(scope),
  ).map((field) => {
    if (
      (platform === "device" && ["type", "subtype"].includes(field.id)) ||
      (platform === "state" &&
        ["from", "to", "not_from", "not_to", "state"].includes(field.id)) ||
      (["state", "numeric_state"].includes(platform) &&
        field.id === "attribute") ||
      (scope === "condition" && platform === "trigger" && field.id === "id")
    )
      field.suggestValues = true;
    const item = fieldItem(section ? field : described(field));
    if (hover === field.id)
      item.card = inputCard(
        scope,
        field.id,
        metadata.get(field.id),
        schema.get(field.id),
      );
    return item;
  });
}
