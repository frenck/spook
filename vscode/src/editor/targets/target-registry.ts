import { mapping } from "../home/action-catalog.ts";

export type TargetKind = "entity" | "device" | "area" | "floor" | "label";
export type Target = {
  id: string;
  name?: string;
  detail?: string;
  search: string;
  disabled?: boolean;
};

type Entry = {
  target: Target;
  aliases: string[];
  labels: string[];
  device?: string;
  area?: string;
  floor?: string;
  domains: Set<string>;
};

function text(value: unknown) {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return;
  return value.trim() || undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => text(item) ?? []) : [];
}

function entries(value: unknown, entity = false) {
  const result = new Map<string, Entry>();
  const valid = entity ? /^[a-z0-9_]+\.[a-z0-9_]+$/ : /^[\p{L}\p{N}\p{M}_-]+$/u;
  if (!Array.isArray(value)) return result;
  for (const row of value) {
    if (!mapping(row) || typeof row.id !== "string" || !valid.test(row.id))
      continue;
    const target: Target = { id: row.id, search: row.id };
    const name = text(row.name);
    if (name) target.name = name;
    if (row.disabled === true) target.disabled = true;
    result.set(row.id, {
      target,
      aliases: strings(row.aliases),
      labels: strings(row.labels),
      device: text(row.device_id),
      area: text(row.area_id),
      floor: text(row.floor_id),
      domains: new Set(),
    });
  }
  return result;
}

export function targetRegistry(raw: unknown) {
  const source = mapping(raw) ? raw : {};
  const registry = {
    entity: entries(source.entities, true),
    device: entries(source.devices),
    area: entries(source.areas),
    floor: entries(source.floors),
    label: entries(source.labels),
  };

  // Resolve each path once per snapshot. An entity's own area takes
  // precedence over its device's area.
  for (const [kind, group] of Object.entries(registry)) {
    for (const entry of group.values()) {
      const { target } = entry;
      const device =
        kind === "entity" && entry.device
          ? registry.device.get(entry.device)
          : undefined;
      const areaId = entry.area ?? device?.area;
      const area =
        (kind === "entity" || kind === "device") && areaId
          ? registry.area.get(areaId)
          : undefined;
      const floorId = kind === "area" ? entry.floor : area?.floor;
      const floor = floorId ? registry.floor.get(floorId) : undefined;
      const parents = [device, area, floor].filter(
        (parent): parent is Entry => !!parent,
      );
      const path = parents.map(({ target }) => target.name ?? target.id);
      if (path.length) target.detail = path.join(" · ");

      const words = new Set<string>();
      const domain = kind === "entity" ? target.id.split(".")[0] : undefined;
      for (const member of [entry, ...parents]) {
        if (domain) member.domains.add(domain);
        words.add(member.target.id);
        if (member.target.name) words.add(member.target.name);
        for (const alias of member.aliases) words.add(alias);
        for (const id of member.labels) {
          const label = registry.label.get(id);
          if (!label) continue;
          if (domain) label.domains.add(domain);
          words.add(id);
          if (label.target.name) words.add(label.target.name);
        }
      }
      target.search = [...words].join(" ");
    }
  }

  return {
    complete: [
      [source.entities, registry.entity.size],
      [source.devices, registry.device.size],
      [source.areas, registry.area.size],
      [source.floors, registry.floor.size],
      [source.labels, registry.label.size],
    ].every(([rows, count]) => Array.isArray(rows) && rows.length === count),
    lookup(kind: TargetKind, id: string) {
      return registry[kind].get(id)?.target;
    },
    list(kind: TargetKind, domains?: string[]): Target[] {
      const result: Target[] = [];
      for (const entry of registry[kind].values()) {
        // A group with no known members may still have unregistered entities.
        if (
          domains?.length &&
          entry.domains.size &&
          !domains.some((domain) => entry.domains.has(domain))
        )
          continue;
        result.push(entry.target);
      }
      return result.sort(
        (a, b) =>
          (a.name ?? a.id).localeCompare(b.name ?? b.id) ||
          a.id.localeCompare(b.id),
      );
    },
  };
}
