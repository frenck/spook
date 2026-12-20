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
  members: (Branch | Leaf)[];
  readonly children: (Branch | Leaf)[];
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

function count(branch: Branch) {
  for (const child of branch.members)
    branch.count += child.kind === "entity" ? 1 : count(child);
  return branch.count;
}

function cacheSearch(this: Leaf, value: string) {
  Object.defineProperty(this, "search", { value, writable: true });
}

// Capture only strings from this inventory. A leaf may outlive its registry,
// and its name or the home's translations may change before the first search.
function deferSearch(leaf: Leaf, terms: string[] | undefined) {
  const { search, name } = leaf;
  if (search === name && !terms?.length) return;
  Object.defineProperty(leaf, "search", {
    get(this: Leaf) {
      let text = search.includes(name) ? search : search + " " + name;
      if (terms?.length) text += " " + terms.join(" ");
      this.search = text;
      return text;
    },
    set: cacheSearch,
  });
}

function branch(
  kind: Branch["kind"],
  { id, name }: Pick<Target, "id" | "name">,
): Branch {
  // Build and scan memberships without comparing names. Only expanding a
  // branch needs display order, and its membership is fixed after loading.
  const members: (Branch | Leaf)[] = [];
  let ordered = false;
  return {
    kind,
    id,
    name: name ?? id,
    members,
    get children() {
      if (!ordered) {
        members.sort(order);
        ordered = true;
      }
      return members;
    },
    count: 0,
  };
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
    (floor ? floors.get(floor)! : noFloor).members.push(area);
  }

  // Entities on a single device can be assigned to different rooms.
  function deviceIn(target: Target, area?: string) {
    const key = (area ?? "") + "/" + target.id;
    let device = devices.get(key);
    if (!device) {
      device = branch("device", target);
      if (target.integrations?.includes("esphome")) device.esphome = true;
      devices.set(key, device);
      (area ? areas.get(area)! : unassigned).members.push(device);
    }
    return device;
  }
  for (const target of registry?.targets("device") ?? [])
    deviceIn(target, registry?.membership("device", target.id)?.area);

  const byId = new Map(states.map((entity) => [entity.id, entity]));
  const integrationTerms = new Map<string, string>();
  function term(id: string) {
    let text = integrationTerms.get(id);
    if (!text) {
      text = id + " " + domainName(id, titles);
      integrationTerms.set(id, text);
    }
    return text;
  }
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
      search,
      integrations,
      domainTitles: titles,
      disabled: target?.disabled,
      hidden: target?.hidden,
      source: definitionSource(id, integrations),
      detail: target?.detail,
      labels: [],
      ...registry?.membership("entity", id),
    };
    deferSearch(leaf, integrations?.map(term));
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
    parent.members.push(leaf);
  }
  for (const target of registry?.targets("entity") ?? [])
    add(target.id, target);
  for (const id of byId.keys()) if (!entities.has(id)) add(id);

  const roots = [...floors.values()].sort(order);
  for (const group of [noFloor, unassigned])
    if (group.members.length) roots.push(group);
  for (const root of roots) count(root);
  // Filter changes reuse the same catalog and any already sorted branches.
  const grouped = new Map<Grouping, Branch[]>();
  function groupedBy(mode: Grouping) {
    if (mode === "location") return roots;
    const cached = grouped.get(mode);
    if (cached) return cached;
    const groups = new Map<string, Branch>();
    const unlabelled = branch("group", { id: "no-label", name: "Unlabeled" });
    for (const leaf of entities.values()) {
      const ids = mode === "domain" ? [leaf.id.split(".")[0]] : leaf.labels;
      if (!ids.length) unlabelled.members.push(leaf);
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
        group.members.push(leaf);
      }
    }
    const result = [...groups.values()].sort(order);
    if (unlabelled.members.length) result.push(unlabelled);
    for (const group of result) group.count = group.members.length;
    grouped.set(mode, result);
    return result;
  }

  return { roots, entities, groupedBy };
}
