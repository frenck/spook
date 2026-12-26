import { compareNames, compareText, t } from "../../../i18n.ts";
import { domainName, type DomainTitles } from "../../home/domain-names.ts";
import type { Entity } from "../../home/entities.ts";
import { definitionSource } from "../../navigation/entities/identity.ts";
import type { Target, targetRegistry } from "../../targets/target-registry.ts";

export type Grouping = "location" | "domain" | "label";

export type Branch = {
  kind: "floor" | "area" | "device" | "group" | "domain" | "label";
  id: string;
  name: string;
  icon?: string;
  level?: number;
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
  labelNames?: string[];
  integrations?: string[];
  domainTitles?: DomainTitles;
};

function order(a: Branch | Leaf, b: Branch | Leaf) {
  return (
    Number(a.kind === "entity") - Number(b.kind === "entity") ||
    compareNames(a.name, b.name) ||
    compareText(a.id, b.id)
  );
}

function count(branch: Branch) {
  for (const child of branch.members)
    branch.count += child.kind === "entity" ? 1 : count(child);
  return branch.count;
}

function branch(
  kind: Branch["kind"],
  { id, name, icon, level }: Pick<Target, "id" | "name" | "icon" | "level">,
): Branch {
  // Build and scan memberships without comparing names. Only expanding a
  // branch needs display order, and its membership is fixed after loading.
  const members: (Branch | Leaf)[] = [];
  let ordered = false;
  return {
    kind,
    id,
    name: name ?? id,
    icon,
    level,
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

export type Catalog = ReturnType<typeof inventory>;

export function inventory(
  registry: ReturnType<typeof targetRegistry> | undefined,
  states: readonly Entity[],
  titles?: DomainTitles,
) {
  const floors = new Map<string, Branch>();
  const areas = new Map<string, Branch>();
  const devices = new Map<string, Branch>();
  const entities = new Map<string, Leaf>();
  const noFloor = branch("group", { id: "no-floor", name: t("Other areas") });
  const unassigned = branch("group", {
    id: "unassigned",
    name: t("Not in an area"),
  });

  for (const target of registry?.targets("floor") ?? [])
    floors.set(target.id, branch("floor", target));
  for (const target of registry?.targets("area") ?? []) {
    const area = branch("area", target);
    areas.set(area.id, area);
    const floor = registry?.membership("area", area.id)?.floor;
    (floors.get(floor ?? "") ?? noFloor).members.push(area);
  }
  const areaBranch = (id = "") => areas.get(id) ?? unassigned;

  // Entities on a single device can be assigned to different rooms.
  function deviceIn(target: Target, area?: string) {
    const key = (area ?? "") + "/" + target.id;
    let device = devices.get(key);
    if (!device) {
      device = branch("device", target);
      if (target.integrations?.includes("esphome")) device.esphome = true;
      devices.set(key, device);
      areaBranch(area).members.push(device);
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
    let search = target?.search ?? id;
    if (!search.includes(name)) search += " " + name;
    const integrations = target?.integrations;
    if (integrations)
      for (const integration of integrations) search += " " + term(integration);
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
      labelNames: target?.labelNames,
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
    const parent = device ? deviceIn(device, leaf.area) : areaBranch(leaf.area);
    parent.members.push(leaf);
  }
  for (const target of registry?.targets("entity") ?? [])
    add(target.id, target);
  for (const id of byId.keys()) if (!entities.has(id)) add(id);

  // Ground up, then basements from the nearest down. Older homes may omit levels.
  const roots = [...floors.values()].sort((a, b) => {
    const left = a.level ?? Infinity;
    const right = b.level ?? Infinity;
    return (
      Number(left < 0) - Number(right < 0) ||
      Math.abs(left) - Math.abs(right) ||
      order(a, b)
    );
  });
  // Without floors there is nothing to be other than, so the rooms come first.
  if (!floors.size) roots.push(...(noFloor.children as Branch[]));
  else if (noFloor.members.length) roots.push(noFloor);
  if (unassigned.members.length) roots.push(unassigned);
  for (const root of roots) count(root);
  // Filter changes reuse the same catalog and any already sorted branches.
  const grouped = new Map<Grouping, Branch[]>();
  function groupedBy(mode: Grouping) {
    if (mode === "location") return roots;
    const cached = grouped.get(mode);
    if (cached) return cached;
    const groups = new Map<string, Branch>();
    const unlabelled = branch("group", {
      id: "no-label",
      name: t("Unlabeled"),
    });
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

  function deviceLocation(id: string) {
    const location = registry?.membership("device", id);
    return {
      areaName: location?.area && areas.get(location.area)?.name,
      floorName: location?.floor && floors.get(location.floor)?.name,
    };
  }
  function deviceDetails(id: string) {
    const device = registry?.lookup("device", id);
    if (!device) return;
    return {
      target: { id, name: device.name ?? id, ...deviceLocation(id) },
      leaves: [...entities.values()].filter((leaf) => leaf.device === id),
    };
  }
  return { roots, entities, groupedBy, deviceLocation, deviceDetails };
}
