import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import type { TargetReference, TargetStep } from "../target-references.ts";
import type { Registry } from "../target-registry.ts";
import {
  type Evidence,
  stepEvidence,
  type StepFilter,
  stepFilter,
} from "./step-filter.ts";
import type { ReachedEntities } from "./words.ts";

type States = ReadonlyMap<string, Entity>;
type CountedReference = Pick<TargetReference, "kind" | "id" | "step">;
type Home = Pick<HomeData, "targets" | "actions" | "platforms" | "inventory">;

const domainOf = (id: string) => id.split(".")[0];

const keyOf = ({ scope, name }: TargetStep) => scope + " " + name;

export function isGroup(registry: Registry, id: string) {
  return (
    id.startsWith("group.") ||
    !!registry.lookup("entity", id)?.integrations?.includes("group")
  );
}

// What a target leaves out again goes with everything in it, also what is
// hidden. A group in there takes its members along.
export function leftOut(
  { excluded }: Pick<TargetStep, "excluded">,
  registry: Registry,
  states?: States,
): Set<string> | undefined {
  if (!excluded) return;
  const result = new Set<string>();

  function entity(id: string): boolean {
    if (result.has(id)) return true;
    result.add(id);

    const group = isGroup(registry, id);
    if (!group && registry.lookup("entity", id)) return true;
    if (!states) return false;
    const state = states.get(id);
    if (!state) return !group;
    // Something with members that is not in the registry can be anything.
    if (!group) return !state.members;
    return (state.members ?? []).every(entity);
  }

  for (const { kind, id } of excluded) {
    if (kind === "entity") {
      if (!entity(id)) return;
      continue;
    }
    const all = { hidden: true, secondary: true };
    for (const member of registry.reach(kind, id, all) ?? [])
      result.add(member);
  }
  return result;
}

const needsMembers = (registry: Registry, { excluded }: TargetStep) =>
  !!excluded?.some(
    ({ kind, id }) =>
      kind === "entity" &&
      (isGroup(registry, id) || !registry.lookup("entity", id)),
  );

// A document keeps this for as long as it exists, so it stands apart from the
// home it came from. Otherwise a connection that is gone stays in memory.
function counted(
  { registry, states }: Evidence,
  filters: ReadonlyMap<string, StepFilter | undefined>,
) {
  const without = new Map<TargetStep, Set<string> | undefined>();
  return {
    registry,
    count({ kind, id, step }: CountedReference): ReachedEntities | undefined {
      const filter = step && filters.get(keyOf(step));
      if (!filter || kind === "entity") return;
      const members = registry.reach(kind, id, filter);
      if (!members) return;

      if (!without.has(step))
        without.set(step, leftOut(step, registry, states));
      const excluded = without.get(step);
      if (!excluded) return;

      return used(
        members.filter((id) => !excluded.has(id)),
        filter,
        registry,
        states,
      );
    },
  };
}

// Read the home once for all these steps. After that, counting asks nothing, so
// a line that is not on the screen costs nothing either.
export async function targetCounter(
  home: Home,
  references: CountedReference[],
) {
  const steps = new Map<string, TargetStep>();
  for (const { kind, step } of references)
    if (step && kind !== "entity") steps.set(keyOf(step), step);

  const filters = new Map<string, StepFilter | undefined>();
  await Promise.all(
    [...steps].map(async ([key, step]) =>
      filters.set(key, await stepFilter(home, step)),
    ),
  );
  const names = await home.targets();
  if (!names) return;
  const evidence = await stepEvidence(
    home,
    [...filters.values()].some((filter) => filter?.needsStates) ||
      references.some(({ step }) => step && needsMembers(names, step)),
  );
  if (!evidence) return;
  return counted(evidence, filters);
}

export type TargetCounter = NonNullable<
  Awaited<ReturnType<typeof targetCounter>>
>;

// One entity without a sure answer makes the number a guess. Then there is
// none.
export function used(
  members: string[],
  filter: StepFilter,
  registry: Pick<Registry, "lookup">,
  states?: States,
): ReachedEntities | undefined {
  const ids: string[] = [];
  for (const id of members) {
    const entry = registry.lookup("entity", id);
    const match = filter.match(id, entry, states?.get(id));
    if (match === "unknown") return;
    if (match === "yes") ids.push(id);
  }

  if (!ids.length) {
    const { domain } = filter;
    const unfit = members.some((id) => !domain || domainOf(id) === domain);
    return { ids, domain, unfit };
  }
  const found = new Set(ids.map(domainOf));
  return { ids, domain: found.size === 1 ? domainOf(ids[0]) : undefined };
}
