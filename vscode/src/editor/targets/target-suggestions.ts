import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  fieldItem,
  mappingItem,
  optionItem,
  type Suggestion,
} from "../completion/completion-items.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import { type Entity, entityDomains } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { compact, targetCard } from "../hover/hover-card.ts";
import type { InputFields } from "../validation/input-schema.ts";
import { entityMatch } from "./entity-filter.ts";
import { used } from "./reach/count.ts";
import {
  selectorFilter,
  type StepFilter,
  stepFilter,
} from "./reach/step-filter.ts";
import { countWords } from "./reach/words.ts";
import { deviceAdvisory, type Inventory } from "./target-health.ts";
import { type TargetContext, targetFields } from "./target-position.ts";
import {
  enabledMembers,
  type Registry,
  type Target,
  type TargetKind,
} from "./target-registry.ts";

function registryItem(target: Target, quote: string): Suggestion {
  const { id, name, detail, search, disabled } = target;
  return {
    ...optionItem({ value: id }, quote),
    kind: "entity",
    displayName: name && name !== id ? name : undefined,
    filterText: search,
    detail: [name, detail, disabled && t("Disabled")]
      .filter(Boolean)
      .join(" · "),
    description: id,
  };
}

// Nothing in it can be used, whatever else there is to know about it. An empty
// area may be waiting for its first lamp.
function useless(
  registry: Registry,
  kind: TargetKind,
  id: string,
  selector: unknown,
  states?: Inventory["states"],
) {
  const members = enabledMembers(registry, kind, id);
  return (
    !!members.length &&
    members.every(
      (member) =>
        entityMatch(
          selector,
          states?.get(member) ?? { id: member, state: "" },
          registry.lookup("entity", member),
        ) === "no",
    )
  );
}

type GroupQuery = {
  kind: TargetKind;
  quote: string;
  // What the step takes.
  selector: unknown;
  filter?: StepFilter;
  // Only this one, for the card about it.
  hover?: string;
};

async function groupItems(
  data: HomeData,
  { kind, quote, selector, filter, hover }: GroupQuery,
) {
  const registry = await data.targets();
  if (!registry) return [];
  const selected = hover ? registry.lookup(kind, hover) : undefined;
  const groups = hover
    ? selected
      ? [selected]
      : []
    : registry.list(kind, entityDomains(selector));
  const inventory =
    groups.length &&
    registry.complete &&
    (filter?.needsStates || kind === "device")
      ? await data.inventory().catch(() => undefined)
      : undefined;
  const states =
    inventory?.registry === registry ? inventory.states : undefined;
  const items: Suggestion[] = [];
  for (const group of groups) {
    if (!hover && group.disabled) continue;
    const item = registryItem(group, quote);
    if (hover) item.card = targetCard(kind, group);
    const advisory =
      states &&
      kind === "device" &&
      deviceAdvisory({ registry, states }, group.id);
    if (advisory) {
      item.detail = [item.detail, advisory].filter(Boolean).join(" · ");
      if (item.card) item.card.value = advisory;
    }
    if (!hover && filter) {
      if (useless(registry, kind, group.id, selector, states)) continue;
      const members = registry.reach(kind, group.id, filter);
      const reached = members && used(members, filter, registry, states);
      if (reached)
        item.detail = [item.detail, countWords(reached)]
          .filter(Boolean)
          .join(" · ");
    }
    items.push(item);
  }
  return items;
}

// A plain domain selector is common enough to resolve once, before looking
// up each registry row. Keep the three-way match for compound selectors and
// incomplete data so an unknown constraint never hides a candidate.
function domainFilter(selector: unknown) {
  if (!mapping(selector)) return;
  const { entity } = selector;
  const filters = Array.isArray(entity) ? entity : [entity];
  if (
    !filters.every(
      (filter) =>
        mapping(filter) &&
        Object.keys(filter).length === 1 &&
        Object.hasOwn(filter, "domain"),
    )
  )
    return;
  const domains = entityDomains(selector);
  if (!domains) return;
  if (domains.length === 1) {
    const prefix = domains[0] + ".";
    return (id: string) => id.startsWith(prefix);
  }
  const allowed = new Set(domains);
  return (id: string) => allowed.has(id.slice(0, id.indexOf(".")));
}

function locationLabel(area?: string, name?: string, floor?: string) {
  let label = area ?? "";
  if (name && name !== area) label = label ? label + " · " + name : name;
  if (floor && floor !== area && floor !== name)
    label = label ? label + " · " + floor : floor;
  return label;
}

// Keep availability and HVAC modes consistent across completion and insertion.
export function targetReading(state: Entity, disabled = false) {
  const reading = disabled ? t("Disabled") : state.state || t("(empty)");
  const unit =
    disabled ||
    state.state === "unavailable" ||
    state.state === "unknown" ||
    state.reading?.domain === "climate"
      ? undefined
      : state.unit;
  return { reading, measurement: unit ? reading + " " + unit : reading };
}

export async function targetItems(
  data: HomeData,
  kind: TargetKind,
  quote: string,
  selector?: unknown,
  hover?: string,
): Promise<Suggestion[]> {
  if (kind !== "entity") {
    const filter = selector ? selectorFilter(selector) : undefined;
    return groupItems(data, { kind, quote, selector, filter, hover });
  }
  const [registry, states] = await Promise.all([
    data.targets(),
    data.entities(),
  ]);
  const items: Suggestion[] = [];
  const byDomain = hover ? undefined : domainFilter(selector);
  for (const state of states) {
    if (byDomain && !byDomain(state.id)) continue;
    if (hover && state.id !== hover) continue;
    const target = registry?.lookup("entity", state.id);
    if (
      !hover &&
      (target?.disabled ||
        (!byDomain &&
          selector &&
          entityMatch(selector, state, target) === "no"))
    )
      continue;
    const name = state.name ?? target?.name;
    const { reading, measurement } = targetReading(state, target?.disabled);
    const place = registry?.entityLocation(state.id);
    const displayName = name && name !== state.id ? name : undefined;
    const context = locationLabel(place?.area, displayName, place?.floor);
    const search = target?.search ?? state.id;
    const detail = name ? name + " · " + measurement : measurement;
    items.push({
      entityPreview: hover
        ? undefined
        : {
            label: {
              label: state.id,
              description: compact(context || place?.device || reading, 90),
            },
            card: () => {
              const { title, value, labels } = targetCard(
                kind,
                target ?? { id: state.id },
                state,
              );
              const facts = [];
              if (place?.device)
                facts.push({ label: t("Device"), value: place.device });
              if (place?.area)
                facts.push({ label: t("Area"), value: place.area });
              if (place?.floor)
                facts.push({ label: t("Floor"), value: place.floor });
              return { kind, title, value, facts, labels };
            },
          },
      kind: "entity",
      label: state.id,
      displayName,
      card: hover
        ? targetCard(kind, target ?? { id: state.id }, state)
        : undefined,
      filterText: name ? search + " " + name : search,
      detail: target?.detail ? detail + " · " + target.detail : detail,
      description: state.id,
    });
  }
  if (hover && !items.length) {
    const target = registry?.lookup("entity", hover);
    if (target) {
      const item = registryItem(target, quote);
      item.card = targetCard(kind, target);
      if (!target.disabled)
        item.detail = [item.detail, t("No current state")]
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
  // There can be a reason for each target that is left out.
  const filter =
    scope === "dashboard" || context.exclude
      ? undefined
      : await stepFilter(data, { scope, name });
  const items =
    kind === "entity"
      ? await targetItems(data, kind, quote, meta?.target, hover)
      : await groupItems(data, {
          kind,
          quote,
          selector: meta?.target,
          filter,
          hover,
        });
  return hover || !existing.length
    ? items
    : items.filter((item) => !existing.includes(item.label));
}
