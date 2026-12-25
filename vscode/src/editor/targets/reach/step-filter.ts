import { mapping } from "../../../protocol/values.ts";
import { actionMetadata } from "../../home/action-catalog.ts";
import { whileTyping } from "../../home/cache.ts";
import { type Entity, entityDomains } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch, type Match } from "../entity-filter.ts";
import type { TargetStep } from "../target-references.ts";
import type { Target } from "../target-registry.ts";

export type StepFilter = {
  // A setting or a diagnostic only counts for a step that is about those.
  secondary: boolean;
  // The one kind of entity it takes, when there is one.
  domain?: string;
  // What an entity is or can do is in its state.
  needsStates: boolean;
  match(id: string, entry?: Target, state?: Entity): Match;
};

// These are in the registry, or in the ID itself.
const known = new Set([
  "domain",
  "integration",
  "include_entities",
  "exclude_entities",
]);

function filtersOf(selector: Record<string, unknown>) {
  const { entity } = selector;
  const filters = mapping(entity) ? (entity.filter ?? entity) : entity;
  return Array.isArray(filters) ? filters : [filters];
}

// Home Assistant passes by what says nothing of itself. An entity that has no
// device class is not one of the motion sensors.
function outspoken(state: Entity): Entity {
  return {
    ...state,
    deviceClass: state.deviceClass ?? "none",
    supportedFeatures: state.supportedFeatures ?? 0,
  };
}

// homeassistant.turn_off takes anything, and passes it on to the action of the
// same name of each kind. What has none is left alone.
function passedOn(services: unknown, name: string): StepFilter | undefined {
  const [domain, service] = name.split(".");
  if (
    domain !== "homeassistant" ||
    !["turn_on", "turn_off", "toggle"].includes(service)
  )
    return;
  return {
    secondary: false,
    needsStates: false,
    match(id) {
      const own = id.split(".")[0];
      return own !== domain && actionMetadata(services, own + "." + service)
        ? "yes"
        : "no";
    },
  };
}

export function selectorFilter(target: unknown): StepFilter | undefined {
  // A target without anything in it takes everything.
  const selector = target ?? {};
  if (!mapping(selector)) return;

  const secondary = selector.primary_entities_only === false;
  if (selector.entity === undefined) {
    // What somebody can pick is limited by its device. That says nothing about
    // the entities the step uses.
    if (selector.device !== undefined) return;
    return { secondary, needsStates: false, match: () => "yes" };
  }

  const domains = entityDomains(selector);
  const needsStates = filtersOf(selector).some(
    (filter) =>
      !mapping(filter) || Object.keys(filter).some((key) => !known.has(key)),
  );
  return {
    secondary,
    domain: domains?.length === 1 ? domains[0] : undefined,
    needsStates,
    match: (id, entry, state) =>
      entityMatch(
        selector,
        state ? outspoken(state) : { id, state: "" },
        entry,
      ),
  };
}

// What a step takes of its target, or nothing when this home does not say.
export async function stepFilter(
  data: Pick<HomeData, "actions" | "platforms">,
  { scope, name }: Pick<TargetStep, "scope" | "name">,
): Promise<StepFilter | undefined> {
  if (scope !== "action") {
    const meta = (await data.platforms.catalog(scope)).get(name);
    return meta && "target" in meta ? selectorFilter(meta.target) : undefined;
  }

  const { services } = await data.actions();
  const meta = actionMetadata(services, name);
  if (!meta || !("target" in meta)) return;
  return passedOn(services, name) ?? selectorFilter(meta.target);
}

type Registry = NonNullable<Awaited<ReturnType<HomeData["targets"]>>>;
export type Evidence = {
  registry: Registry;
  states?: ReadonlyMap<string, Entity>;
};

// The states of a home are a lot to ask for. Most steps only want a kind of
// entity, and that is in the ID.
export async function stepEvidence(
  home: Pick<HomeData, "targets" | "inventory">,
  needsStates: boolean,
): Promise<Evidence | undefined> {
  if (needsStates) {
    // The names and the states have to be of the same moment.
    const inventory = await home.inventory(whileTyping);
    if (inventory) return inventory;
  }
  const registry = await home.targets();
  return registry && { registry };
}

// Tell for each entity whether it counts for this step. What nobody can tell
// about is not left out in silence.
export function usable(filter?: StepFilter, evidence?: Partial<Evidence>) {
  return (id: string) => {
    if (!filter) return true;
    const entry = evidence?.registry?.lookup("entity", id);
    return (
      !entry?.disabled &&
      filter.match(id, entry, evidence?.states?.get(id)) !== "no"
    );
  };
}
