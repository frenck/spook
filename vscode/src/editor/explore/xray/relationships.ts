import { validLinkId } from "../../../connection/entity-link.ts";
import { displayName } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { mapping, mappings } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";
import { notChecked, unreadParts } from "./unread.ts";

export type Focus = { kind: "entity" | "device"; id: string };
type Dashboard = { kind: "dashboard"; id: string };
type Destination = Focus | Dashboard;
type Consumer = { kind: "entity"; id: string } | Dashboard;
type Registry = Awaited<ReturnType<HomeData["targets"]>>;
// Which way a relationship points. On the left is what this needs: when that
// breaks, this breaks too. On the right is what needs this. Also the order in
// which they are shown.
const groupsOf = {
  uses: [
    "Uses",
    "Calls",
    "Targets devices",
    "Depends on hubs",
    // An entity needs the device it is on.
    "Belongs to",
  ],
  usedBy: [
    "Used by",
    "Indirect consumers",
    "Entities on this device",
    "Downstream devices",
  ],
} as const;
export type SideName = keyof typeof groupsOf;
type Group = (typeof groupsOf)[SideName][number];
export type Relationship = {
  target: Destination;
  name: string;
  evidence: string;
  missing?: boolean;
  source?: "focus" | "target";
};

// What can use something, in the order in which they are shown.
export const consumerKinds = [
  "automation",
  "script",
  "scene",
  "group",
  "helper",
  "template",
  "dashboard",
];

export function roleNames(value: unknown) {
  const labels = {
    starts: t("Trigger"),
    checks: t("Condition"),
    does: t("Action"),
    shows: t("Display"),
  };
  return Object.entries(labels)
    .filter(([role]) => Array.isArray(value) && value.includes(role))
    .map(([, label]) => label)
    .join(", ");
}

export function consumerIds(kind: string, id: unknown): Consumer[] {
  if (typeof id !== "string") return [];
  if (kind === "dashboard")
    return /^[a-z0-9_-]+$/.test(id) ? [{ kind: "dashboard", id }] : [];
  // A single helper can own several entities.
  return id
    .split(", ")
    .filter((value) => validLinkId("entity", value))
    .map((id) => ({ kind: "entity", id }));
}

function via(kind: "area" | "floor" | "label", name: string) {
  if (kind === "area") return t("Via area {0}", name);
  if (kind === "floor") return t("Via floor {0}", name);
  return t("Via label {0}", name);
}

function consumers(
  uses: Record<string, unknown>,
  focus: Focus,
  registry: Registry,
  add: Add,
  downstream?: Set<string>,
) {
  for (const kind of consumerKinds) {
    for (const row of mappings(uses[kind])) {
      const entities = Array.isArray(row.entities)
        ? row.entities.filter((id): id is string => validLinkId("entity", id))
        : [];
      const named =
        focus.kind === "entity"
          ? entities.includes(focus.id)
          : entities.length > 0;
      const through = mappings(row.through).flatMap(({ kind, name, id }) => {
        if (kind !== "area" && kind !== "floor" && kind !== "label") return [];
        const label = displayName(name, displayName(id, ""));
        return label ? [via(kind, label)] : [];
      });
      // Behind a hub, the IDs and roles describe the downstream devices.
      const devices = Array.isArray(row.devices)
        ? row.devices.filter(
            (id): id is string =>
              typeof id === "string" && !!downstream?.has(id),
          )
        : [];
      if (downstream && !devices.length) continue;
      const direct =
        !downstream &&
        (named || (focus.kind === "device" && row.device === true));
      if (!downstream && !direct && row.device !== true && !through.length)
        continue;
      const group = direct ? "Used by" : "Indirect consumers";
      const deviceName =
        devices.length === 1 && registry?.lookup("device", devices[0])?.name;
      const evidence = [
        downstream &&
          (deviceName
            ? t("Via {0}", displayName(deviceName, ""))
            : devices.length === 1
              ? t("Via a downstream device")
              : t("Via {0} downstream devices", devices.length)),
        downstream &&
          row.another_network === true &&
          t("May have another route"),
        !downstream && row.device === true && t("Names the device"),
        !downstream &&
          named &&
          focus.kind === "device" &&
          (entities.length === 1
            ? t("Via {0}", entities[0])
            : t("Via {0} entities", entities.length)),
        ...through,
        roleNames(row.roles) ||
          (named && focus.kind === "entity" && t("Names the entity")),
        row.off === "switched_off" && t("Off"),
        row.off === "disabled" && t("Disabled"),
        row.off === "failed_to_load" && t("Failed to load"),
      ]
        .filter(Boolean)
        .join(" · ");
      const targets = consumerIds(kind, row.id);
      for (const target of targets)
        add(group, target, evidence, {
          label: targets.length === 1 ? row.name : undefined,
          source:
            direct && (focus.kind === "entity" || row.device === true)
              ? "target"
              : undefined,
        });
    }
  }
}

type Add = (
  group: Group,
  target: Destination,
  evidence: string,
  options?: {
    label?: unknown;
    missing?: boolean;
    source?: Relationship["source"];
  },
) => void;

function dependencies(
  reach: Record<string, unknown>,
  registry: Registry,
  add: Add,
) {
  const calls = new Set<string>();
  for (const call of mappings(reach.calls)) {
    if (!validLinkId("entity", call.id) || !call.id.startsWith("script."))
      continue;
    calls.add(call.id);
    add("Calls", { kind: "entity", id: call.id }, t("Script"), {
      label: call.name,
      missing: call.known === false,
      source: "focus",
    });
  }
  for (const row of mappings(reach.entities)) {
    if (!validLinkId("entity", row.entity_id) || calls.has(row.entity_id))
      continue;
    add(
      "Uses",
      { kind: "entity", id: row.entity_id },
      roleNames(row.roles) || t("Names the entity"),
      { missing: row.known === false, source: "focus" },
    );
  }
  if (mapping(reach.devices))
    for (const [id, device] of Object.entries(reach.devices)) {
      if (
        !mapping(device) ||
        !Array.isArray(device.how) ||
        !validLinkId("device", id)
      )
        continue;
      const how = device.how.flatMap((way) => {
        if (typeof way !== "string") return [];
        const [kind, id, extra] = way.split(":");
        if (
          (kind !== "area" && kind !== "floor" && kind !== "label") ||
          !id ||
          !/^[\p{L}\p{N}\p{M}_-]+$/u.test(id) ||
          extra !== undefined
        )
          return [];
        return [via(kind, displayName(registry?.lookup(kind, id)?.name, id))];
      });
      const direct = device.how.includes("device");
      if (direct || how.length)
        add(
          "Targets devices",
          { kind: "device", id },
          [direct && t("Names the device"), ...how, roleNames(device.roles)]
            .filter(Boolean)
            .join(" · "),
          { source: direct ? "focus" : undefined },
        );
    }
  if (mapping(reach.hubs))
    for (const [id, count] of Object.entries(reach.hubs))
      if (
        validLinkId("device", id) &&
        typeof count === "number" &&
        Number.isSafeInteger(count) &&
        count > 0
      )
        add(
          "Depends on hubs",
          { kind: "device", id },
          count === 1
            ? t("1 device connects through this hub")
            : t("{0} devices connect through this hub", count),
        );
}

function devices(
  impact: Record<string, unknown>,
  focus: Focus,
  registry: Registry,
  add: Add,
) {
  const owner = mapping(impact.thing) && impact.thing.device_id;
  if (focus.kind === "entity") {
    if (validLinkId("device", owner))
      add("Belongs to", { kind: "device", id: owner }, t("Device"));
    return;
  }
  if (mapping(impact.behind)) {
    const downstream = new Set<string>();
    for (const field of ["devices", "another_network"]) {
      const ids = impact.behind[field];
      if (!Array.isArray(ids)) continue;
      for (const id of ids)
        if (validLinkId("device", id) && id !== focus.id) {
          downstream.add(id);
          add(
            "Downstream devices",
            { kind: "device", id },
            field === "devices"
              ? t("Behind this hub")
              : t("Via another network · May have another route"),
          );
        }
    }
    for (const field of ["uses", "reached"]) {
      const uses = impact.behind[field];
      if (mapping(uses)) consumers(uses, focus, registry, add, downstream);
    }
  }
  if (registry)
    for (const { id } of registry.targets("entity"))
      if (registry.membership("entity", id)?.device === focus.id)
        add("Entities on this device", { kind: "entity", id }, t("Entity"));
}

// Only after "read", no relationships means that there are none. Spook never
// reads everything behind a "limited" side, and trying again changes nothing.
export type Coverage = "read" | "limited" | "partial" | "failed";

export type Side = {
  groups: Map<string, Relationship[]>;
  notes: string[];
  coverage: Coverage;
};
type Xray = Record<SideName, Side>;

function partial(side: Side, note: string) {
  side.notes.push(note);
  if (side.coverage !== "failed") side.coverage = "partial";
}

function failed(side: Side, note: string) {
  side.notes.push(note);
  side.coverage = "failed";
}

function newSide(): Side {
  return { groups: new Map(), notes: [], coverage: "read" };
}

export function unreadXray(): Xray {
  const xray = { uses: newSide(), usedBy: newSide() };
  failed(xray.uses, t("Spook could not read what this uses."));
  failed(xray.usedBy, t("Spook could not read what uses this."));
  return xray;
}

export async function readXray(
  remote: Remote,
  focus: Focus,
  data?: HomeData,
): Promise<Xray> {
  const uses = newSide();
  const usedBy = newSide();
  const { client } = remote;
  if (!validLinkId(focus.kind, focus.id) || !can({ client }, "xray.browse")) {
    for (const side of [uses, usedBy]) failed(side, t("X-ray is unavailable."));
    return { uses, usedBy };
  }
  const outgoing =
    focus.kind === "entity" && /^(automation|script)\./.test(focus.id);
  // Below, a question without an answer becomes a side that failed. Without the
  // registry an entity still has its relationships, under their IDs.
  const [impact, reach, registry] = await Promise.all([
    client
      .request("spook/xray/impact", { [focus.kind + "_id"]: focus.id })
      .catch(() => undefined),
    outgoing
      ? client
          .request("spook/xray/reach", { place: focus.id })
          .catch(() => undefined)
      : undefined,
    data?.targets().catch(() => undefined),
  ]);
  const found = new Map<Group, Relationship[]>();
  const seen = new Map<string, Relationship>();
  const add: Add = (
    group,
    target,
    evidence,
    { label, missing, source } = {},
  ) => {
    if (target.id === focus.id && target.kind === focus.kind) return;
    // A consumer can use both the hub itself and something behind it.
    const relation = group === "Indirect consumers" ? "Used by" : group;
    const key = [relation, target.kind, target.id].join("/");
    const previous = seen.get(key);
    if (previous) {
      if (previous.evidence !== evidence) previous.evidence += " / " + evidence;
      return;
    }
    const fallback =
      target.kind === "dashboard"
        ? undefined
        : registry?.lookup(target.kind, target.id)?.name;
    // A missing script action can share its old ID with a different entity.
    const name = missing
      ? target.id
      : displayName(
          label === target.id ? undefined : label,
          displayName(fallback, target.id),
        );
    const links = found.get(group) ?? [];
    const link = { target, name, evidence, missing, source };
    seen.set(key, link);
    links.push(link);
    found.set(group, links);
  };
  const answered =
    mapping(impact) &&
    mapping(impact.thing) &&
    impact.thing[focus.kind + "_id"] === focus.id &&
    (focus.kind === "entity" || impact.thing.entity_id === null) &&
    mapping(impact.uses);

  if (outgoing) {
    if (mapping(reach) && mapping(reach.place) && reach.place.id === focus.id) {
      dependencies(reach, registry, add);
      if (Array.isArray(reach.place.unsure) && reach.place.unsure.length)
        partial(uses, t("Some targets are unresolved."));
    } else failed(uses, t("Spook could not read what this uses."));
  } else {
    // What a group, a scene or a template needs is not in any answer. The
    // device of an entity is, together with what uses it.
    uses.coverage = "limited";
    if (focus.kind === "entity" && !answered)
      failed(uses, t("Spook could not read what this uses."));
  }

  if (answered) {
    consumers(impact.uses as Record<string, unknown>, focus, registry, add);
    devices(impact, focus, registry, add);
    const unread = unreadParts(impact.not_read);
    if (unread.length) partial(usedBy, notChecked(unread));
  } else failed(usedBy, t("Spook could not read what uses this."));
  // The entities of a device come from the registry, not from X-ray.
  if (focus.kind === "device" && !registry)
    failed(usedBy, t("Spook could not read which entities this device has."));

  const xray: Xray = { uses, usedBy };
  for (const side of ["uses", "usedBy"] as const)
    for (const group of groupsOf[side]) {
      const links = found.get(group);
      if (links) xray[side].groups.set(group, links);
    }
  return xray;
}
