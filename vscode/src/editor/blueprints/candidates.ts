import { mapping } from "../../protocol/values.ts";
import { type Entity, entityDomains } from "../home/entities.ts";
import type { TargetKind, targetRegistry } from "../targets/target-registry.ts";
import { acceptsDevice, acceptsEntity } from "./selectors.ts";

type Registry = ReturnType<typeof targetRegistry>;

export type Candidate = {
  kind: TargetKind;
  id: string;
  name?: string;
  detail?: string;
  integrations?: string[];
  search: string;
};

export const targetKinds: TargetKind[] = [
  "entity",
  "device",
  "area",
  "floor",
  "label",
];

export function needsStates(kind: TargetKind | undefined, settings: unknown) {
  return (
    !kind || kind === "entity" || (mapping(settings) && settings.entity != null)
  );
}

function deviceFor(registry: Registry | undefined, id: string) {
  if (!registry?.complete || !registry.lookup("entity", id)) return;
  const device = registry.membership("entity", id)?.device;
  return device ? registry.lookup("device", device) : null;
}

// What a selector accepts from this home. A selector of one kind passes its
// own settings; a target selector (no kind) carries a filter per kind, and
// may be asked for only some of them.
export function selectorCandidates(
  registry: Registry | undefined,
  states: Entity[],
  settings: Record<string, unknown>,
  kind?: TargetKind,
  types: TargetKind[] = kind ? [kind] : targetKinds,
): Candidate[] {
  const entity = kind === "entity" ? settings : settings.entity;
  const domains = entityDomains({ entity });
  const filters = mapping(entity) ? entity : { filter: entity };
  const device =
    kind === "device" ? (settings.filter ?? settings) : settings.device;

  const candidates: Candidate[] = [];
  const byId =
    entity && types.some((type) => type !== "entity")
      ? new Map(states.map((state) => [state.id, state]))
      : undefined;
  function hasMember(type: TargetKind, id: string) {
    if (!byId) return true;
    const ids = registry?.members?.(type, id);
    // An incomplete registry or a missing state cannot disprove a match.
    if (!ids) return true;
    if (!ids.length) return !kind;
    return ids.some((member) => {
      const entry = registry?.lookup("entity", member);
      if (entry?.disabled) return false;
      const state = byId.get(member);
      if (!state && domains && !domains.includes(member.split(".")[0]))
        return false;
      return !state || acceptsEntity(filters, state, entry);
    });
  }

  // Both constraints must be satisfied by the same device in a location.
  // Compute eligible locations once, including devices with no live state.
  const areas = new Set<string>();
  const floors = new Set<string>();
  const locations =
    registry?.complete &&
    settings.device &&
    types.some((t) => t === "area" || t === "floor");
  if (locations && registry) {
    for (const item of registry.targets("device")) {
      if (!acceptsDevice(device, item) || !hasMember("device", item.id))
        continue;
      const place = registry.membership("device", item.id);
      if (place?.area) areas.add(place.area);
      if (place?.floor) floors.add(place.floor);
    }
  }
  for (const type of types) {
    if (type === "entity") {
      for (const state of states) {
        const entry = registry?.lookup(type, state.id);
        if (
          !acceptsEntity(filters, state, entry, deviceFor(registry, state.id))
        )
          continue;
        const name = state.name ?? entry?.name;
        candidates.push({
          kind: type,
          id: state.id,
          name,
          detail: entry?.detail,
          integrations: entry?.integrations,
          search:
            name && !entry?.search.includes(name)
              ? (entry?.search ?? state.id) + " " + name
              : (entry?.search ?? state.id),
        });
      }
      continue;
    }

    for (const item of registry?.list(type, domains) ?? []) {
      if (item.disabled || (type === "device" && !acceptsDevice(device, item)))
        continue;
      if (locations && (type === "area" || type === "floor")) {
        if (!(type === "area" ? areas : floors).has(item.id)) continue;
      } else if (type !== "label" && !hasMember(type, item.id)) continue;
      candidates.push({ kind: type, ...item });
    }
  }
  return candidates;
}
