import { compareText } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

export type TargetKind = "entity" | "device" | "area" | "floor" | "label";
export type Target = {
  id: string;
  name?: string;
  icon?: string;
  level?: number;
  detail?: string;
  search: string;
  disabled?: boolean;
  hidden?: boolean;
  // A setting or a diagnostic of a device, not what somebody uses it for.
  secondary?: boolean;
  integrations?: string[];
  manufacturer?: string;
  model?: string;
  modelId?: string;
};

type Entry = {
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

type Registry = Omit<
  ReturnType<typeof buildRegistry>,
  "entityLocation" | "members" | "reach" | "contextFields" | "renamedEntity"
> & {
  entityLocation?(
    id: string,
  ): { device?: string; area?: string; floor?: string } | undefined;
  renamedEntity?(id: string): string | undefined;
  contextFields?(entityId: string): string[];
  members?(kind: TargetKind, id: string): string[] | undefined;
  reach?(
    kind: TargetKind,
    id: string,
    include?: Included,
  ): string[] | undefined;
};

// What Home Assistant leaves out of an area, a floor, a label or a device,
// unless somebody asks for it.
type Included = { hidden?: boolean; secondary?: boolean };

export function targetRegistry(raw: unknown): Registry {
  return buildRegistry(raw);
}

function buildRegistry(raw: unknown) {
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
          words.add(id);
          if (label.target.name) words.add(label.target.name);
        }
      }
      target.search = [...words].join(" ");
    }
  }

  // Who belongs where, the way Home Assistant looks it up for a target. Most
  // documents never ask, so nothing is sorted before somebody does.
  let sorted: ReturnType<typeof sort> | undefined;
  function sort() {
    const under = new Map<string, Entry[]>();
    const add = (key: string, entry: Entry) => {
      const list = under.get(key);
      if (list) list.push(entry);
      else under.set(key, [entry]);
    };
    for (const [kind, group] of Object.entries(registry))
      for (const entry of group.values()) {
        for (const parent of ["device", "area", "floor", "parent"] as const)
          if (entry[parent]) add(`${kind} ${parent} ${entry[parent]}`, entry);
        for (const label of entry.labels) add(`${kind} label ${label}`, entry);
      }
    return (
      kind: TargetKind,
      by: "device" | "area" | "floor" | "parent" | "label",
      id: string,
    ) => under.get(`${kind} ${by} ${id}`) ?? [];
  }

  function reached(
    kind: TargetKind,
    id: string,
    { hidden, secondary }: Included,
  ) {
    const under = (sorted ??= sort());
    const found = new Set<string>();
    const seen = ({ target }: Entry) =>
      !target.disabled && (hidden || !target.hidden);
    function take(entries: Entry[]) {
      for (const entry of entries)
        if (seen(entry) && (secondary || !entry.target.secondary))
          found.add(entry.target.id);
    }

    function device(id: string) {
      take(under("entity", "device", id));
      // A device that is part of another one comes along, wherever it is.
      for (const { target } of under("device", "parent", id))
        take(under("entity", "device", target.id));
    }

    // An entity with an area of its own is not where its device is.
    function area(id: string) {
      take(under("entity", "area", id));
      for (const { target } of under("device", "area", id))
        take(under("entity", "device", target.id).filter(({ area }) => !area));
    }

    switch (kind) {
      case "device":
        device(id);
        break;
      case "area":
        area(id);
        break;
      case "floor":
        for (const { target } of under("area", "floor", id)) area(target.id);
        break;
      case "label":
        // Somebody who labels a setting means that setting.
        for (const entry of under("entity", "label", id))
          if (seen(entry)) found.add(entry.target.id);
        for (const { target } of under("device", "label", id))
          device(target.id);
        for (const { target } of under("area", "label", id)) area(target.id);
        break;
      case "entity":
        break;
    }
    return [...found];
  }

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
    reach(kind: TargetKind, id: string, include: Included = {}) {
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
