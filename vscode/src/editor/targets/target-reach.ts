import type { Entry, TargetKind } from "./target-registry.ts";

type Groups = Record<TargetKind, ReadonlyMap<string, Entry>>;

// What Home Assistant leaves out of an area, a floor, a label or a device,
// unless the target asks for it.
export type ReachOptions = { hidden?: boolean; secondary?: boolean };

// What sits directly in a device, an area, a floor, a label or another device.
function sorted(registry: Groups) {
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

// Which entities a target gets to, the way Home Assistant looks it up. Most
// documents never ask, so nothing is sorted before the first question.
export function targetReach(registry: Groups) {
  let index: ReturnType<typeof sorted> | undefined;

  return (
    kind: TargetKind,
    id: string,
    { hidden, secondary }: ReachOptions,
  ): string[] => {
    const under = (index ??= sorted(registry));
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
        // A label on a setting means that setting.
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
  };
}
