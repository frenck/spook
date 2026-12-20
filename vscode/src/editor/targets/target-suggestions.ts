import { mapping } from "../../protocol/values.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import {
  entityDetail,
  fieldItem,
  mappingItem,
  optionItem,
  type Suggestion,
} from "../completion/completion-items.ts";
import { targetCard } from "../hover/hover-card.ts";
import { deviceAdvisory, type Inventory } from "./target-health.ts";
import { entityMatch } from "./entity-filter.ts";
import { entityDomains } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import type { InputFields } from "../validation/input-schema.ts";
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

function groupMatches(
  inventory: Inventory,
  kind: TargetKind,
  target: Target,
  selector: unknown,
) {
  const { registry, states } = inventory;
  const ids = registry.members?.(kind, target.id);
  if (!ids?.length) return;
  let matches = 0;
  let unknown = 0;
  let total = 0;
  for (const id of ids) {
    const entry = registry.lookup("entity", id);
    if (entry?.disabled) continue;
    total++;
    const state = states.get(id);
    const result = state ? entityMatch(selector, state, entry) : "unknown";
    if (result === "yes") matches++;
    if (result === "unknown") unknown++;
  }
  if (!total || unknown === total) return;
  return { matches, unknown, total };
}

async function groupItems(
  data: HomeData,
  kind: TargetKind,
  quote: string,
  selector: unknown,
  hover?: string,
) {
  const registry = await data.targets();
  if (!registry) return [];
  const selected = hover ? registry.lookup(kind, hover) : undefined;
  const groups = hover
    ? selected
      ? [selected]
      : []
    : registry.list(kind, entityDomains(selector));
  const filter = mapping(selector) && selector.entity;
  const inventory =
    groups.length &&
    registry.complete &&
    registry.members &&
    (filter || kind === "device")
      ? await data.inventory().catch(() => undefined)
      : undefined;
  const items: Suggestion[] = [];
  for (const group of groups) {
    if (!hover && group.disabled) continue;
    const item = registryItem(group, quote);
    if (hover) item.card = targetCard(kind, group);
    if (inventory?.registry === registry) {
      const advisory = kind === "device" && deviceAdvisory(inventory, group.id);
      if (advisory) {
        item.detail = [item.detail, advisory].filter(Boolean).join(" · ");
        if (item.card) item.card.value = advisory;
      }
      const counts = filter
        ? groupMatches(inventory, kind, group, selector)
        : undefined;
      if (counts) {
        const { matches, total, unknown } = counts;
        if (!hover && !matches && !unknown) continue;
        const summary =
          `${matches} of ${total} match` +
          (unknown ? ` · ${unknown} unknown` : "");
        item.detail = [item.detail, summary].filter(Boolean).join(" · ");
        if (item.card)
          item.card.facts = [{ label: "Registered entities", value: summary }];
      }
    }
    items.push(item);
  }
  return items;
}

export async function targetItems(
  data: HomeData,
  kind: TargetKind,
  quote: string,
  selector?: unknown,
  hover?: string,
): Promise<Suggestion[]> {
  if (kind !== "entity") return groupItems(data, kind, quote, selector, hover);
  const [registry, states] = await Promise.all([
    data.targets(),
    data.entities(),
  ]);
  const items: Suggestion[] = [];
  for (const state of states) {
    if (hover && state.id !== hover) continue;
    const target = registry?.lookup("entity", state.id);
    if (
      !hover &&
      (target?.disabled || entityMatch(selector, state, target) === "no")
    )
      continue;
    const name = state.name ?? target?.name;
    // Keep availability and HVAC modes consistent with the hover card.
    // A cached measurement can outlive a registry disable event.
    const reading = target?.disabled ? "Disabled" : state.state || "(empty)";
    const unit =
      target?.disabled ||
      state.state === "unavailable" ||
      state.state === "unknown" ||
      state.reading?.domain === "climate"
        ? undefined
        : state.unit;
    items.push({
      kind: "entity",
      label: state.id,
      displayName: name && name !== state.id ? name : undefined,
      card: hover
        ? targetCard(kind, target ?? { id: state.id }, state)
        : undefined,
      filterText: [target?.search ?? state.id, name].filter(Boolean).join(" "),
      detail: [
        entityDetail({ id: state.id, name, state: reading, unit }),
        target?.detail,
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
    scope === "dashboard"
      ? undefined
      : scope === "action"
        ? actionMetadata((await data.actions()).services, name)
        : (await data.platforms.catalog(scope)).get(name);
  if (scope !== "action" && meta && !mapping(meta.target)) return [];
  // Custom actions can omit the target description. Only a closed validator
  // can rule out every target key. Keep hover available for existing IDs.
  if (
    scope === "action" &&
    !hover &&
    data.supportsSchemas &&
    meta &&
    !("target" in meta) &&
    mapping(meta.fields)
  ) {
    const schema: InputFields = await data.schema(name);
    const fields = meta.fields;
    if (
      schema.closed &&
      !targetFields.some((key) => schema.has(key) || Object.hasOwn(fields, key))
    )
      return [];
  }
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
      scope !== "dashboard" &&
      !context.exclude &&
      !existing.includes("exclude") &&
      targetFields.some((key) => existing.includes(key))
    ) {
      items.push(mappingItem("exclude"));
    }
    return items;
  }
  const kind = context.field.slice(0, -3) as TargetKind;
  const items = await targetItems(data, kind, quote, meta?.target, hover);
  return hover ? items : items.filter((item) => !existing.includes(item.label));
}
