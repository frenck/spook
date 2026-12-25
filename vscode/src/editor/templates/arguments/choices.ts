import { t } from "../../../i18n.ts";
import {
  triggerCard,
  triggerGroups,
  triggerSummary,
} from "../../automations/trigger-groups.ts";
import { attributeOptions } from "../../completion/entity-options.ts";
import type { CompletionSource } from "../../completion/source.ts";
import type { HomeData } from "../../home/home-data.ts";
import { stateSuggestions } from "../../home/state-suggestions.ts";
import { type HoverCard, targetCard } from "../../hover/hover-card.ts";
import type { TargetKind } from "../../targets/target-registry.ts";
import { targetItems } from "../../targets/target-suggestions.ts";
import { variablesAt } from "../../variables/variable-scope.ts";
import { comparisonTriggers } from "../members/trigger.ts";
import { argumentValues } from "../template-functions.ts";
import type { TemplatePosition } from "../template-position.ts";
import { attributeChoices } from "./attributes.ts";
import { argumentText } from "./escape.ts";
import { targetKinds } from "./targets.ts";

type Call = NonNullable<TemplatePosition["call"]>;
type Choice = {
  entityPreview?: import("../../completion/completion-items.ts").Suggestion["entityPreview"];
  value: string;
  detail: string;
  displayName?: string;
  search?: string;
  card?: HoverCard;
};
const names = new Map<string, TargetKind>([
  ["area_id", "area"],
  ["floor_id", "floor"],
  ["label_id", "label"],
  ["device_id", "device"],
]);

function parameter(call: Call, index: number, name: string) {
  if (call.used.includes(name)) return false;
  const position = index - (call.kind === "function" ? 0 : 1);
  return (
    position >= 0 &&
    (call.keyword
      ? call.keyword === name && call.index - call.used.length <= position
      : call.index === position && !call.used.length)
  );
}

async function integrations(data: HomeData, ids: boolean) {
  const entries = await data.configEntries().catch(() => []);
  if (ids)
    return entries.map(({ id, title, domain }) => ({
      value: id,
      displayName: title || undefined,
      detail: [title, domain].filter(Boolean).join(" · "),
      search: [id, title, domain].join(" "),
    }));
  const options = new Map<string, Choice>();
  for (const { domain, title } of entries) {
    options.set(domain, { value: domain, detail: t("Integration domain") });
    if (title)
      options.set(title, {
        value: title,
        detail: t("Configuration entry · {0}", domain),
      });
  }
  const registry = await data.targets();
  if (registry)
    for (const kind of ["entity", "device"] as const) {
      for (const target of registry.targets(kind))
        for (const domain of target.integrations ?? []) {
          if (!options.has(domain))
            options.set(domain, {
              value: domain,
              detail: t("Integration domain"),
            });
        }
    }
  return [...options.values()];
}

async function byName(data: HomeData, kind: TargetKind) {
  const registry = await data.targets();
  const unique = new Map<string, Choice | undefined>();
  for (const target of registry?.list(kind) ?? []) {
    if (!target.name || target.disabled) continue;
    unique.set(
      target.name,
      unique.has(target.name)
        ? undefined
        : {
            value: target.name,
            detail: target.id,
            search: target.search,
            card: targetCard(kind, target),
          },
    );
  }
  return [...unique.values()].filter((item): item is Choice => !!item);
}

async function choices(
  data: HomeData,
  call: Call,
  hover?: string,
): Promise<Choice[]> {
  const { name, firstArgument } = call;
  if (
    (call.comparison && name === "state_attr") ||
    (name === "is_state_attr" && parameter(call, 2, "value"))
  ) {
    const { attribute } = call;
    if (
      !firstArgument ||
      !attribute ||
      call.kind === "filter" ||
      (!call.comparison && call.index !== (call.kind === "function" ? 2 : 1))
    )
      return [];
    const entity = (await data.entities()).find(
      (entry) => entry.id === firstArgument,
    );
    return entity
      ? attributeOptions(entity, attribute).map((value) => ({
          value,
          detail: firstArgument + " · " + attribute,
        }))
      : [];
  }
  if (parameter(call, 1, "attr_name")) {
    const fields = attributeChoices(name);
    if (fields.length)
      return fields.map((field) => ({
        value: field.name,
        detail: field.description,
      }));
  }
  if (
    firstArgument &&
    (call.comparison ||
      (["state_attr", "is_state_attr", "is_state"].includes(name) &&
        parameter(call, 1, name === "is_state" ? "state" : "name")))
  ) {
    const entity = (await data.entities()).find(
      (entry) => entry.id === firstArgument,
    );
    if (!entity) return [];
    if (call.comparison || name === "is_state")
      return (await stateSuggestions(data, [entity])).map(
        ({ value, detail }) => ({
          value,
          detail: entity.id + " · " + detail,
        }),
      );
    return argumentValues(entity, name).map((value) => ({
      value,
      detail: firstArgument,
    }));
  }
  if (name === "integration_entities" && parameter(call, 0, "entry_name"))
    return integrations(data, false);
  if (name === "config_entry_attr" && parameter(call, 0, "config_entry_id"))
    return integrations(data, true);
  const kind = names.get(name);
  const named =
    kind &&
    parameter(
      call,
      0,
      kind === "device" ? "entity_id_or_device_name" : "lookup_value",
    );
  const kinds = targetKinds(call, await data.functions().catch(() => []));
  const groups = await Promise.all(
    kinds.map(async (kind) => {
      const items = await targetItems(data, kind, "", undefined, hover);
      return items.map(
        ({ label, filterText, displayName, detail, card, entityPreview }) => ({
          entityPreview,
          displayName,
          value: label,
          search: filterText,
          detail: [kind[0].toUpperCase() + kind.slice(1), detail]
            .filter(Boolean)
            .join(" · "),
          card,
        }),
      );
    }),
  );
  return [...(named ? await byName(data, kind) : []), ...groups.flat()];
}

export async function argumentChoices(
  source: CompletionSource,
  position: TemplatePosition,
  hover = false,
) {
  const { data, kind, text } = source;
  const { quote, call, start, end, yamlQuote } = position;
  if (!quote) return [];
  const value = hover ? text.slice(start, end) : undefined;
  if (value === "") return [];
  let items: Choice[];
  if (position.triggerId) {
    if (kind !== "automation" || position.locals?.has("trigger")) return [];
    const groups = triggerGroups(comparisonTriggers(text, start));
    items = [...groups.values()]
      .filter((group) => group.definitions.length)
      .map((group) => ({
        value: group.id,
        detail: triggerSummary(group),
        search: [
          group.id,
          ...group.definitions.map((entry) => entry.title),
        ].join(" "),
        card: triggerCard(group),
      }));
  } else {
    if (!data || !call) return [];
    if (
      call.kind === "function" &&
      (position.locals?.has(call.name) ||
        (kind &&
          variablesAt(text, start, kind).some(
            (variable) => variable.name === call.name,
          )))
    )
      return [];
    items = await choices(data, call, value);
  }
  const seen = new Set<string>(hover ? undefined : position.expanded);
  return items.flatMap((item) => {
    const insert = argumentText(item.value, quote, yamlQuote);
    if (!insert || (hover && insert !== value) || seen.has(insert)) return [];
    seen.add(insert);
    return [{ ...item, insert }];
  });
}
