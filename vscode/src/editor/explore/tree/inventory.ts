import { definitionSource } from "../../navigation/entities/identity.ts";
import { domainName, type DomainTitles } from "../../home/domain-names.ts";
import type { Entity } from "../../home/entities.ts";
import type { Target, targetRegistry } from "../../targets/target-registry.ts";

export type Grouping = "location" | "domain" | "label";

export type Branch = {
  kind: "floor" | "area" | "device" | "group" | "domain" | "label";
  id: string;
  name: string;
  esphome?: boolean;
  children: (Branch | Leaf)[];
  count: number;
};

export type Leaf = {
  kind: "entity";
  id: string;
  name: string;
  detail?: string;
  search: string;
  disabled?: boolean;
  hidden?: boolean;
  entity?: Entity;
  source?: "template" | "helper" | "scene" | "managed";
  device?: string;
  deviceName?: string;
  area?: string;
  areaName?: string;
  floor?: string;
  floorName?: string;
  labels: string[];
  integrations?: string[];
  domainTitles?: DomainTitles;
};

const names = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function order(a: Branch | Leaf, b: Branch | Leaf) {
  return (
    Number(a.kind === "entity") - Number(b.kind === "entity") ||
    names.compare(a.name, b.name) ||
    a.id.localeCompare(b.id)
  );
}

function countAndSort(branch: Branch) {
  branch.children.sort(order);
  for (const child of branch.children)
    branch.count += child.kind === "entity" ? 1 : countAndSort(child);
  return branch.count;
}

function branch(
  kind: Branch["kind"],
  { id, name }: Pick<Target, "id" | "name">,
): Branch {
  return { kind, id, name: name ?? id, children: [], count: 0 };
}

export function inventory(
  registry: ReturnType<typeof targetRegistry> | undefined,
  states: readonly Entity[],
  titles?: DomainTitles,
) {
  const floors = new Map<string, Branch>();
  const areas = new Map<string, Branch>();
  const devices = new Map<string, Branch>();
  const entities = new Map<string, Leaf>();
  const noFloor = branch("group", {
    id: "no-floor",
    name: "Areas without a floor",
  });
  const unassigned = branch("group", { id: "unassigned", name: "Unassigned" });

  for (const target of registry?.targets("floor") ?? [])
    floors.set(target.id, branch("floor", target));
  for (const target of registry?.targets("area") ?? []) {
    const area = branch("area", target);
    areas.set(area.id, area);
    const floor = registry?.membership("area", area.id)?.floor;
    (floor ? floors.get(floor)! : noFloor).children.push(area);
  }

  // Entities on a single device can be assigned to different rooms.
  function deviceIn(target: Target, area?: string) {
    const key = (area ?? "") + "/" + target.id;
    let device = devices.get(key);
    if (!device) {
      device = branch("device", target);
      if (target.integrations?.includes("esphome")) device.esphome = true;
      devices.set(key, device);
      (area ? areas.get(area)! : unassigned).children.push(device);
    }
    return device;
  }
  for (const target of registry?.targets("device") ?? [])
    deviceIn(target, registry?.membership("device", target.id)?.area);

  const byId = new Map(states.map((entity) => [entity.id, entity]));
  function add(id: string, target?: Target) {
    const entity = byId.get(id);
    const name = entity?.name ?? target?.name ?? id;
    const search = target?.search ?? id;
    const integrations = target?.integrations;
    const leaf: Leaf = {
      kind: "entity",
      id,
      name,
      entity,
      search: [
        search,
        ...(search.includes(name) ? [] : [name]),
        ...(integrations ?? []).flatMap((id) => [id, domainName(id, titles)]),
      ].join(" "),
      integrations,
      domainTitles: titles,
      disabled: target?.disabled,
      hidden: target?.hidden,
      source: definitionSource(id, integrations),
      detail: target?.detail,
      labels: [],
      ...registry?.membership("entity", id),
    };
    entities.set(id, leaf);
    const device = leaf.device && registry?.lookup("device", leaf.device);
    // Keep names distinct even when an entity shares its device's name
    // or a name contains the separator used in the compact tree path.
    if (device) leaf.deviceName = device.name ?? device.id;
    if (leaf.area) leaf.areaName = areas.get(leaf.area)?.name;
    if (leaf.floor) leaf.floorName = floors.get(leaf.floor)?.name;
    const parent = device
      ? deviceIn(device, leaf.area)
      : leaf.area
        ? areas.get(leaf.area)!
        : unassigned;
    parent.children.push(leaf);
  }
  for (const target of registry?.targets("entity") ?? [])
    add(target.id, target);
  for (const id of byId.keys()) if (!entities.has(id)) add(id);

  const roots = [...floors.values()].sort(order);
  for (const group of [noFloor, unassigned])
    if (group.children.length) roots.push(group);
  for (const root of roots) countAndSort(root);
  function groupedBy(mode: Grouping) {
    if (mode === "location") return roots;
    const groups = new Map<string, Branch>();
    const unlabelled = branch("group", { id: "no-label", name: "Unlabeled" });
    for (const leaf of entities.values()) {
      const ids = mode === "domain" ? [leaf.id.split(".")[0]] : leaf.labels;
      if (!ids.length) unlabelled.children.push(leaf);
      for (const id of ids) {
        let group = groups.get(id);
        if (!group) {
          const name =
            mode === "label"
              ? registry?.lookup("label", id)?.name
              : domainName(id, titles);
          group = branch(mode, { id, name });
          groups.set(id, group);
        }
        group.children.push(leaf);
      }
    }
    const result = [...groups.values()].sort(order);
    if (unlabelled.children.length) result.push(unlabelled);
    for (const group of result) countAndSort(group);
    return result;
  }

  return { roots, entities, groupedBy };
}
