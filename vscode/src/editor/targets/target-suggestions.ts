import { mapping } from "../../protocol/values.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import {
  entityDetail,
  fieldItem,
  mappingItem,
  optionItem,
  type Suggestion,
} from "../completion/completion-items.ts";
import { targetCard } from "../completion/hover-card.ts";
import { entityDomains } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { targetFields, type TargetContext } from "./target-position.ts";
import type { Target, TargetKind } from "./target-registry.ts";

function registryItem(target: Target, quote: string): Suggestion {
  const { id, name, detail, search, disabled } = target;
  return {
    ...optionItem({ value: id }, quote),
    kind: "entity",
    displayName: name && name !== id ? name : undefined,
    filterText: search,
    detail: [name, detail, disabled && "Disabled"].filter(Boolean).join(" · "),
    description: id,
  };
}

export async function targetItems(
  data: HomeData,
  kind: TargetKind,
  quote: string,
  domains?: string[],
  hover?: string,
): Promise<Suggestion[]> {
  const [registry, states] = await Promise.all([
    data.targets(),
    kind === "entity" ? data.entities() : [],
  ]);
  if (kind !== "entity") {
    if (hover) {
      const target = registry?.lookup(kind, hover);
      return target
        ? [{ ...registryItem(target, quote), card: targetCard(kind, target) }]
        : [];
    }
    return (registry?.list(kind, domains) ?? [])
      .filter((target) => !target.disabled)
      .map((target) => registryItem(target, quote));
  }

  const items: Suggestion[] = [];
  for (const state of states) {
    if (
      hover
        ? state.id !== hover
        : domains && !domains.includes(state.id.split(".")[0])
    )
      continue;
    const target = registry?.lookup("entity", state.id);
    if (target?.disabled && !hover) continue;
    const name = state.name ?? target?.name;
    items.push({
      kind: "entity",
      label: state.id,
      card: hover
        ? targetCard(kind, target ?? { id: state.id }, state)
        : undefined,
      filterText: [target?.search ?? state.id, name].filter(Boolean).join(" "),
      detail: [
        entityDetail({ ...state, name }),
        target?.detail,
        target?.disabled && "Disabled",
      ]
        .filter(Boolean)
        .join(" · "),
      description: state.id,
    });
  }
  if (hover && !items.length) {
    const target = registry?.lookup("entity", hover);
    if (target) {
      const item = registryItem(target, quote);
      item.card = targetCard(kind, target);
      if (!target.disabled)
        item.detail = [item.detail, "No current state"]
          .filter(Boolean)
          .join(" · ");
      items.push(item);
    }
  }
  return items;
}

export async function targetSuggestions(
  data: HomeData,
  context: TargetContext,
  quote: string,
  hover?: string,
): Promise<Suggestion[]> {
  const { scope, name, existing } = context;
  const meta =
    scope === "action"
      ? actionMetadata((await data.actions()).services, name)
      : (await data.platforms.catalog(scope)).get(name);
  if (scope !== "action" && meta && !mapping(meta.target)) return [];
  if (context.kind === "field") {
    const fields = targetFields.filter(
      (key) =>
        !existing.includes(key) &&
        (key === "entity_id" || data.supportsTargets),
    );
    const items = fields.map((id) =>
      fieldItem({ id, required: false, suggestValues: true }),
    );
    if (
      !context.exclude &&
      !existing.includes("exclude") &&
      targetFields.some((key) => existing.includes(key))
    ) {
      items.push(mappingItem("exclude"));
    }
    return items;
  }
  const kind = context.field.slice(0, -3) as TargetKind;
  const domains = entityDomains(meta?.target);
  const items = await targetItems(data, kind, quote, domains, hover);
  return hover ? items : items.filter((item) => !existing.includes(item.label));
}
