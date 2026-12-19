import { mapping } from "../../protocol/values.ts";
import { entityDomains, type Entity } from "../home/entities.ts";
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
  for (const type of types) {
    if (type === "entity") {
      for (const state of states) {
        const entry = registry?.lookup(type, state.id);
        if (!acceptsEntity(filters, state, entry)) continue;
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
      candidates.push({ kind: type, ...item });
    }
  }
  return candidates;
}
