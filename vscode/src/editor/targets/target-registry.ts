import { compareText } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { type ReachOptions, targetReach } from "./target-reach.ts";

export type TargetKind = "entity" | "device" | "area" | "floor" | "label";
export type Target = {
  id: string;
  name?: string;
  icon?: string;
  level?: number;
  detail?: string;
  // Its own labels, and those of the device and the area it is in.
  labelNames?: string[];
  search: string;
  disabled?: boolean;
  hidden?: boolean;
  // A setting or a diagnostic of a device, not what the device is there for.
  secondary?: boolean;
  integrations?: string[];
  manufacturer?: string;
  model?: string;
  modelId?: string;
};

export type Entry = {
  target: Target;
  aliases: string[];
  labels: string[];
  device?: string;
  area?: string;
  floor?: string;
  parent?: string;
  domains: Set<string>;
  members?: Set<string>;
};

function text(value: unknown) {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return;
  return value.trim() || undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => text(item) ?? []) : [];
}

function entries(value: unknown, kind?: TargetKind) {
  const entity = kind === "entity";
  const result = new Map<string, Entry>();
  const valid = entity ? /^[a-z0-9_]+\.[a-z0-9_]+$/ : /^[\p{L}\p{N}\p{M}_-]+$/u;
  if (!Array.isArray(value)) return result;
  for (const row of value) {
    if (!mapping(row) || typeof row.id !== "string" || !valid.test(row.id))
      continue;
    const target: Target = { id: row.id, search: row.id };
    const name = text(row.name);
    if (name) target.name = name;
    if (kind === "area" || kind === "floor") {
      const icon = text(row.icon);
      if (icon) target.icon = icon;
    }
    if (
      kind === "floor" &&
      typeof row.level === "number" &&
      Number.isSafeInteger(row.level)
    )
      target.level = row.level;
    const integrations = strings(row.integrations).filter((id) =>
      /^[a-z0-9_]+$/.test(id),
    );
    if (integrations.length) target.integrations = integrations;
    if (kind === "device") {
      const manufacturer = text(row.manufacturer);
      const model = text(row.model);
      const modelId = text(row.model_id);
      if (manufacturer) target.manufacturer = manufacturer;
      if (model) target.model = model;
      if (modelId) target.modelId = modelId;
    }
    if (row.disabled === true) target.disabled = true;
    if (entity && row.hidden === true) target.hidden = true;
    if (entity && text(row.category)) target.secondary = true;
    result.set(row.id, {
      target,
      aliases: strings(row.aliases),
      labels: strings(row.labels),
      device: text(row.device_id),
      area: text(row.area_id),
      floor: text(row.floor_id),
      parent: text(row.parent_id),
      domains: new Set(),
    });
  }
  return result;
}

export type Registry = ReturnType<typeof targetRegistry>;

// The entities in a device, an area, a floor or a label that are not disabled.
export function enabledMembers(
  registry: Pick<Registry, "members" | "lookup">,
  kind: TargetKind,
  id: string,
) {
  return (registry.members(kind, id) ?? []).filter(
    (member) => !registry.lookup("entity", member)?.disabled,
  );
}

export function targetRegistry(raw: unknown) {
  const source = mapping(raw) ? raw : {};
  const registry = {
    entity: entries(source.entities, "entity"),
    device: entries(source.devices, "device"),
    area: entries(source.areas, "area"),
    floor: entries(source.floors, "floor"),
    label: entries(source.labels),
  };

  // An entity's own area takes precedence over its device's area.
  function location(kind: string, entry: Entry) {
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
    return { device, area, floor };
  }

  for (const [kind, group] of Object.entries(registry)) {
    for (const entry of group.values()) {
      const { target } = entry;
      const { device, area, floor } = location(kind, entry);
      const parents = [device, area, floor].filter(
        (parent): parent is Entry => !!parent,
      );
      const path = parents.map(({ target }) => target.name ?? target.id);
      if (path.length) target.detail = path.join(" · ");

      const words = new Set<string>();
      const labels = new Set<string>();
      const domain = kind === "entity" ? target.id.split(".")[0] : undefined;
      for (const member of [entry, ...parents]) {
        if (domain) {
          member.domains.add(domain);
          if (member !== entry) (member.members ??= new Set()).add(target.id);
        }
        words.add(member.target.id);
        if (member.target.name) words.add(member.target.name);
        for (const alias of member.aliases) words.add(alias);
        for (const id of member.labels) {
          const label = registry.label.get(id);
          if (!label) continue;
          // Home Assistant expands labels on entities, devices and areas.
          if (domain && member !== floor) {
            label.domains.add(domain);
            (label.members ??= new Set()).add(target.id);
          }
          labels.add(label.target.name ?? id);
          words.add(id);
          if (label.target.name) words.add(label.target.name);
        }
      }
      if (labels.size) target.labelNames = [...labels];
      target.search = [...words].join(" ");
    }
  }

  // How many entities, or devices, go by the same name.
  function countNames(kind: "entity" | "device") {
    const counts = new Map<string, number>();
    for (const { target } of registry[kind].values()) {
      const { name, disabled } = target;
      if (name && !disabled) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }
  let names: Record<"entity" | "device", Map<string, number>> | undefined;

  const reached = targetReach(registry);
  const complete = [
    [source.entities, registry.entity.size],
    [source.devices, registry.device.size],
    [source.areas, registry.area.size],
    [source.floors, registry.floor.size],
    [source.labels, registry.label.size],
  ].every(([rows, count]) => Array.isArray(rows) && rows.length === count);
  const renames = mapping(source.entity_renames) ? source.entity_renames : {};
  return {
    complete,
    renamedEntity(id: string) {
      const replacement = renames[id];
      if (
        typeof replacement === "string" &&
        registry.entity.has(replacement) &&
        !registry.entity.has(id) &&
        replacement.split(".")[0] === id.split(".")[0]
      )
        return replacement;
    },
    contextFields(entityId: string) {
      const entry = registry.entity.get(entityId);
      if (!entry) return [];
      const { device, area, floor } = location("entity", entry);
      const fields: string[] = [];
      if (device?.target.name) fields.push("device_name");
      if (area?.target.name) fields.push("area_name");
      if (floor?.target.name) fields.push("floor_name");
      return fields;
    },
    members(kind: TargetKind, id: string) {
      if (!complete || kind === "entity") return;
      const group = registry[kind].get(id);
      if (group) return [...(group.members ?? [])];
    },
    // What a target gets to in this home: one of its parts, before it is known
    // what the step can use of it.
    reach(kind: TargetKind, id: string, include: ReachOptions = {}) {
      if (complete && kind !== "entity" && registry[kind].has(id))
        return reached(kind, id, include);
    },
    *targets(kind: TargetKind) {
      for (const { target } of registry[kind].values()) yield target;
    },
    entityLocation(id: string) {
      const entry = registry.entity.get(id);
      if (!entry) return;
      const { device, area, floor } = location("entity", entry);
      return {
        device: device?.target.name,
        area: area?.target.name ?? area?.target.id,
        floor: floor?.target.name ?? floor?.target.id,
      };
    },
    // Where it is, when its name alone does not tell which one it is.
    placeOfNamesake(kind: TargetKind, id: string) {
      if (kind !== "entity" && kind !== "device") return;
      const entry = registry[kind].get(id);
      if (!entry?.target.name) return;
      names ??= { entity: countNames("entity"), device: countNames("device") };
      if ((names[kind].get(entry.target.name) ?? 0) < 2) return;
      const { device, area, floor } = location(kind, entry);
      return (area ?? device ?? floor)?.target.name;
    },
    membership(kind: TargetKind, id: string) {
      const entry = registry[kind].get(id);
      if (!entry) return;
      const { device, area, floor } = location(kind, entry);
      return {
        device: device?.target.id,
        area: area?.target.id,
        floor: floor?.target.id,
        labels: [
          ...new Set(
            [entry, device, area].flatMap((item) => item?.labels ?? []),
          ),
        ],
      };
    },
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
          compareText(a.name ?? a.id, b.name ?? b.id) ||
          compareText(a.id, b.id),
      );
    },
  };
}
