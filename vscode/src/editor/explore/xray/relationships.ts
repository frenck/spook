import { validLinkId } from "../../../connection/entity-link.ts";
import { displayName } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";

export type Focus = { kind: "entity" | "device"; id: string };
type Destination = Focus | { kind: "dashboard"; id: string };
type Registry = Awaited<ReturnType<HomeData["targets"]>>;
export type Relationship = {
  target: Destination;
  name: string;
  evidence: string;
  missing?: boolean;
};

function rows(value: unknown) {
  return Array.isArray(value) ? value.filter(mapping) : [];
}

function roles(value: unknown) {
  const labels = {
    starts: "Trigger",
    checks: "Condition",
    does: "Action",
    shows: "Display",
  };
  return Object.entries(labels)
    .filter(([role]) => Array.isArray(value) && value.includes(role))
    .map(([, label]) => label)
    .join(", ");
}

function consumerIds(kind: string, id: unknown): Destination[] {
  if (typeof id !== "string") return [];
  if (kind === "dashboard")
    return /^[a-z0-9_-]+$/.test(id) ? [{ kind: "dashboard", id }] : [];
  // A single helper can own several entities.
  return id
    .split(", ")
    .filter((value) => validLinkId("entity", value))
    .map((id) => ({ kind: "entity", id }));
}

function consumers(uses: Record<string, unknown>, focus: Focus, add: Add) {
  for (const kind of [
    "automation",
    "script",
    "scene",
    "group",
    "helper",
    "template",
    "dashboard",
  ]) {
    for (const row of rows(uses[kind])) {
      const named =
        Array.isArray(row.entities) &&
        (focus.kind === "entity"
          ? row.entities.includes(focus.id)
          : row.entities.some((id) => validLinkId("entity", id)));
      const through = rows(row.through).flatMap(({ kind, name }) => {
        if (kind !== "area" && kind !== "floor" && kind !== "label") return [];
        return ["Via " + kind + " " + displayName(name, "")];
      });
      // Naming a device does not imply use of any particular entity on it.
      const direct = named || (focus.kind === "device" && row.device === true);
      if (!direct && row.device !== true && !through.length) continue;
      const group = direct ? "Used by" : "Indirect consumers";
      const evidence = [
        !named && row.device === true && "Names the device",
        named && focus.kind === "device" && "Via an entity",
        ...through,
        roles(row.roles),
        row.off === "switched_off" && "Off",
        row.off === "disabled" && "Disabled",
        row.off === "failed_to_load" && "Failed to load",
      ]
        .filter(Boolean)
        .join(" · ");
      for (const target of consumerIds(kind, row.id))
        add(group, target, evidence, row.name);
    }
  }
}

type Add = (
  group: string,
  target: Destination,
  evidence: string,
  name?: unknown,
  missing?: boolean,
) => void;

function dependencies(reach: Record<string, unknown>, add: Add) {
  const calls = new Set<string>();
  for (const call of rows(reach.calls)) {
    if (!validLinkId("entity", call.id) || !call.id.startsWith("script."))
      continue;
    calls.add(call.id);
    add(
      "Calls",
      { kind: "entity", id: call.id },
      "Script",
      call.name,
      call.known === false,
    );
  }
  for (const row of rows(reach.entities)) {
    if (!validLinkId("entity", row.entity_id) || calls.has(row.entity_id))
      continue;
    add(
      "Uses",
      { kind: "entity", id: row.entity_id },
      roles(row.roles),
      undefined,
      row.known === false,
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
      const how = device.how.filter(
        (value): value is string =>
          typeof value === "string" &&
          /^(area|label|floor):[a-z0-9_-]+$/.test(value),
      );
      if (device.how.includes("device") || how.length)
        add(
          "Targets devices",
          { kind: "device", id },
          [roles(device.roles), ...how].filter(Boolean).join(" · "),
        );
    }
  if (mapping(reach.hubs))
    for (const id of Object.keys(reach.hubs))
      if (validLinkId("device", id))
        add("Depends on hubs", { kind: "device", id }, "Hub");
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
      add("Belongs to", { kind: "device", id: owner }, "Device");
    return;
  }
  if (mapping(impact.behind)) {
    for (const field of ["devices", "another_network"]) {
      const ids = impact.behind[field];
      if (!Array.isArray(ids)) continue;
      for (const id of ids)
        if (validLinkId("device", id))
          add(
            "Downstream devices",
            { kind: "device", id },
            field === "devices"
              ? "Behind this hub"
              : "Via another network · May have another route",
          );
    }
  }
  if (registry)
    for (const { id } of registry.targets("entity"))
      if (registry.membership("entity", id)?.device === focus.id)
        add("Entities on this device", { kind: "entity", id }, "Entity");
}

export async function readXray(remote: Remote, focus: Focus, data?: HomeData) {
  const groups = new Map<string, Relationship[]>();
  const notes: string[] = [];
  const { client } = remote;
  if (
    !validLinkId(focus.kind, focus.id) ||
    !client.result.capabilities.includes("xray.browse")
  )
    return { groups, notes: ["X-ray is unavailable."] };
  const outgoing =
    focus.kind === "entity" && /^(automation|script)\./.test(focus.id);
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
  const add: Add = (group, target, evidence, label, missing) => {
    if (target.id === focus.id && target.kind === focus.kind) return;
    const fallback =
      target.kind === "dashboard"
        ? undefined
        : registry?.lookup(target.kind, target.id)?.name;
    const name = displayName(label, displayName(fallback, target.id));
    const links = groups.get(group) ?? [];
    links.push({ target, name, evidence, missing });
    groups.set(group, links);
  };
  if (outgoing) {
    if (mapping(reach) && mapping(reach.place) && reach.place.id === focus.id) {
      dependencies(reach, add);
      if (Array.isArray(reach.place.unsure) && reach.place.unsure.length)
        notes.push("Some targets are unresolved.");
    } else notes.push("Dependencies unavailable.");
  }
  if (
    mapping(impact) &&
    mapping(impact.thing) &&
    impact.thing[focus.kind + "_id"] === focus.id &&
    (focus.kind === "entity" || impact.thing.entity_id === null) &&
    mapping(impact.uses)
  ) {
    consumers(impact.uses, focus, add);
    devices(impact, focus, registry, add);
    const unread = impact.not_read;
    if (
      mapping(unread) &&
      ([
        unread.unsure,
        unread.dashboards_not_loaded,
        unread.dashboards_drawn_by_home_assistant,
      ].some((list) => Array.isArray(list) && list.length) ||
        (mapping(unread.disabled) &&
          Object.values(unread.disabled).some(
            (n) => typeof n === "number" && n > 0,
          )))
    )
      notes.push("Some consumers may be missing.");
  } else notes.push("Consumers unavailable.");
  return { groups, notes };
}
