import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { rows } from "../automations/automation-rows.ts";
import {
  actionDataContext,
  at,
  type Context,
  positionAt,
} from "../completion/action-position.ts";
import { inTarget, type TargetContext } from "../targets/target-position.ts";
import { lineStart } from "../yaml/lines.ts";
import type { YamlDocument } from "../yaml/parse.ts";
import { cardSlots } from "./card-position.ts";
import { dashboardCards, opaque } from "./layout.ts";
import { pictureFields } from "./picture-fields.ts";
import { referenceSource, safeMaps } from "./reference-source.ts";
import { visibilityRows } from "./visibility/rows.ts";

type DashboardContext =
  | Context
  | TargetContext
  | { kind: "registry"; target: "area" | "device" | "floor" | "label" };

const gestures = [
  "tap_action",
  "hold_action",
  "double_tap_action",
  "icon_tap_action",
  "icon_hold_action",
  "icon_double_tap_action",
];

export function* dashboardActions(root: YAMLMap, builtIn = false) {
  for (const card of dashboardCards(root, builtIn)) {
    for (const key of gestures) {
      const action = card.get(key, true);
      if (isMap(action) && !opaque(action, builtIn)) yield action;
    }
  }
}

function tapContext(action: YAMLMap, offset: number) {
  const type = action.get("action");
  if (type !== "perform-action" && type !== "call-service") return;

  const key = type === "perform-action" ? "perform_action" : "service";
  if (at(action.get(key, true), offset)) return { kind: "action" } as const;
  const name = action.get(key);
  if (typeof name !== "string" || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(name))
    return;
  const data = action.get("data", true) ?? action.get("service_data", true);
  return (
    inTarget(action, { scope: "action", name }, offset) ??
    actionDataContext(data, name, offset)
  );
}

function scalarList(value: unknown, offset: number) {
  return (
    isSeq(value) &&
    value.items.some((item) => isScalar(item) && at(item, offset))
  );
}

function entityPeers(ids: unknown, offset: number) {
  if (isSeq(ids) && (ids.anchor || ids.tag)) return;
  const entries = isSeq(ids) ? ids.items : [ids];
  if (
    !entries.some(
      (id) => isScalar(id) && !id.anchor && !id.tag && at(id, offset),
    )
  )
    return;
  return entries.flatMap((id) =>
    isScalar(id) &&
    !id.tag &&
    !id.anchor &&
    !at(id, offset) &&
    typeof id.value === "string"
      ? [id.value]
      : [],
  );
}

// Which entities a card takes in its `entity`.
export const domainsOfCard = new Map<string, string | string[]>([
  ["alert", ["alarm_control_panel", "binary_sensor", "cover", "lock"]],
  ["humidifier", "humidifier"],
  ["plant-status", "plant"],
  ["timer-list", "timer_list"],
  ["todo-list", "todo"],
  ["thermostat", ["climate", "water_heater"]],
  ["sensor", ["counter", "input_number", "number", "sensor"]],
  ["light", "light"],
  ["alarm-panel", "alarm_control_panel"],
  ["media-control", "media_player"],
]);

function dashboardContext(
  text: string,
  root: YAMLMap,
  offset: number,
): DashboardContext | undefined {
  const safe = safeMaps(root);
  for (const view of rows(root.get("views", true))) {
    if (!safe.has(view)) continue;
    if (scalarList(view.get("badges", true), offset)) return { kind: "entity" };
  }
  // Only cards have these fields. Badges, entity rows and arbitrary card
  // payloads can use the same type names with different meanings.
  for (const card of cardSlots(root, safe)) {
    if (!card.range || offset < card.range[0] || offset >= card.range[1])
      continue;
    const type = card.get("type");
    if (typeof type !== "string") continue;
    if (type === "logbook") {
      const target = card.get("target", true);
      if (isMap(target) && safe.has(target)) {
        const context = inTarget(
          card,
          { scope: "dashboard", name: type },
          offset,
        );
        if (
          context &&
          !context.exclude &&
          (context.kind === "field" ||
            entityPeers(target.get(context.field, true), offset))
        )
          return context;
      }
    }
    if (type === "calendar") {
      const ids = card.get("entities", true);
      const existing = isSeq(ids) && entityPeers(ids, offset);
      if (existing)
        return {
          kind: "entity",
          domain: "calendar",
          ...(existing.length && { existing }),
        };
    }
    const domain = domainsOfCard.get(type);
    if (domain) {
      const field = card.get("entity", true);
      if (isScalar(field) && !field.tag && !field.anchor && at(field, offset))
        return { kind: "entity", domain };
    }
    if (type === "picture" || type.startsWith("picture-")) {
      for (const key of pictureFields(type)) {
        const field = card.get(key, true);
        if (isScalar(field) && !field.tag && !field.anchor && at(field, offset))
          return {
            kind: "entity",
            domain: key === "camera_image" ? "camera" : ["image", "person"],
          };
      }
    }
    if (type !== "markdown" && type !== "area") continue;
    const ids = card.get(
      type === "markdown" ? "entity_id" : "exclude_entities",
      true,
    );
    if (type === "area" && !isSeq(ids)) continue;
    const existing = entityPeers(ids, offset);
    if (existing)
      return { kind: "entity", ...(existing.length && { existing }) };
  }
  for (const card of dashboardCards(root, true)) {
    if (!safe.has(card)) continue;
    const entity = card.get("entity", true);
    if (
      (isScalar(entity) &&
        !entity.tag &&
        !entity.anchor &&
        at(entity, offset)) ||
      scalarList(card.get("entities", true), offset) ||
      scalarList(card.get("badges", true), offset)
    )
      return { kind: "entity" };
    if (at(card.get("area", true), offset))
      return { kind: "registry", target: "area" };
    for (const target of ["area", "device", "floor", "label"] as const)
      if (at(card.get(target + "_id", true), offset))
        return { kind: "registry", target };
  }
  for (const action of dashboardActions(root, true)) {
    if (!safe.has(action)) continue;
    if (!action.range || offset < action.range[0] || offset >= action.range[1])
      continue;
    if (
      action.get("action") === "more-info" &&
      at(action.get("entity", true), offset)
    )
      return { kind: "entity" };
    const result = tapContext(action, offset);
    if (result) return result;
  }
  // Dashboard visibility uses its own condition language. Older state checks
  // omit "condition" and spell the entity key "entity".
  for (const row of visibilityRows(root, safe)) {
    const type = row.get("condition");
    if (type === "location" && !row.has("locations")) {
      const target = row.get("target", true);
      if (!isMap(target) || !safe.has(target)) continue;
      const ids = target.get("entity_id", true);
      const existing = entityPeers(ids, offset);
      if (!existing) continue;
      return { kind: "entity", domain: "zone", existing };
    }
    if (
      type === "state" ||
      type === "numeric_state" ||
      (!row.has("condition") && (row.has("state") || row.has("state_not")))
    ) {
      if (row.has("entity") && row.has("entity_id")) continue;
      if (type === "numeric_state") {
        for (const key of ["above", "below"]) {
          const limit = row.get(key, true);
          if (
            !isScalar(limit) ||
            limit.tag ||
            limit.anchor ||
            !at(limit, offset)
          )
            continue;
          // positionAt substitutes a probe. Check the original spelling so
          // literal thresholds such as 12.5 never become entity hovers.
          if (
            /^["']?(?:[a-z][a-z0-9_]*(?:\.[a-z0-9_]*)?)?["']?(?=[\s,\]}#]|$)/.test(
              text.slice(offset),
            )
          )
            return { kind: "entity" };
        }
      }
      const entity = row.get(row.has("entity") ? "entity" : "entity_id", true);
      if (
        isScalar(entity) &&
        !entity.tag &&
        !entity.anchor &&
        at(entity, offset)
      )
        return { kind: "entity" };
    }
  }
}

// A theme can contain spaces, emoji and escaped quotes. Keep the range
// inside the original quotes and only accept literal values in layout slots.
function themeCursor(text: string, cursor: number) {
  const before = text.slice(lineStart(text, cursor), cursor);
  const blank =
    /(?:^|\s)theme: +$/.test(before) &&
    /^(?: +#.*| *)\r?(?:\n|$)/.test(text.slice(cursor));
  const source = referenceSource(
    blank ? text.slice(0, cursor) + "probe" + text.slice(cursor) : text,
  );
  if (!source) return;
  const { root, safe } = source;
  for (const row of [
    ...rows(root.get("views", true)),
    ...dashboardCards(root, true),
  ]) {
    if (!safe.has(row)) continue;
    const node = row.get("theme", true);
    if (
      !isScalar(node) ||
      !node.range ||
      node.tag ||
      node.anchor ||
      node.type?.startsWith("BLOCK_")
    )
      continue;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (!quote && start === end) continue;
    if (start > cursor || cursor > end) continue;
    if (blank && start === cursor && node.value === "probe")
      return { kind: "theme" as const, start, end: start };
    const raw = text.slice(start, end);
    if (/[\r\n]|\{[{%#]|\[\[/.test(raw)) return;
    return {
      kind: "theme" as const,
      start,
      end,
      ...(typeof node.value === "string" && raw !== node.value
        ? { decoded: node.value }
        : {}),
    };
  }
}

// Every place that holds a link to a view: what it is in, and the field.
export function* linkPlaces(root: YAMLMap): Generator<[YAMLMap, string]> {
  for (const view of rows(root.get("views", true)))
    if (!opaque(view) && view.get("subview") === true)
      yield [view, "back_path"];
  // Older area cards use a direct path until a tap action overrides it.
  for (const card of dashboardCards(root, true))
    if (card.get("type") === "area" && !card.get("tap_action"))
      yield [card, "navigation_path"];
  for (const row of dashboardActions(root, true))
    if (row.get("action") === "navigate") yield [row, "navigation_path"];
}

// Those that are safe to complete or change, without anything around them that
// can make it something else.
export function* navigationSlots(root: YAMLMap, safe: Set<YAMLMap>) {
  for (const [owner, field] of linkPlaces(root)) {
    const subview = owner.get("subview", true);
    if (field === "back_path" && isScalar(subview))
      if (subview.tag || subview.anchor) continue;
    if (safe.has(owner)) yield owner.get(field, true);
  }
}

// Let YAML identify the full scalar, including in flow mappings. Leave
// quotes, query parameters, fragments and comments outside the edit.
function navigationCursor(text: string, cursor: number, before: string) {
  const blank =
    /(?:navigation_path|back_path)["']?:[ \t]+$/.test(before) &&
    /^(?:[ \t]+#.*|[ \t]*[,}\]]|[ \t]*\r?(?:\n|$))/.test(text.slice(cursor));
  const source = referenceSource(
    blank ? text.slice(0, cursor) + "probe" + text.slice(cursor) : text,
  );
  if (!source) return;
  for (const node of navigationSlots(source.root, source.safe)) {
    if (
      !isScalar(node) ||
      !node.range ||
      node.tag ||
      node.anchor ||
      node.type?.startsWith("BLOCK_")
    )
      continue;
    const padding = node.type === "PLAIN" ? 0 : 1;
    const start = node.range[0] + padding;
    const end = node.range[1] - padding;
    if (cursor < start || cursor > end) continue;
    if (blank && start === cursor && node.value === "probe")
      return { kind: "navigation" as const, start, end: start };
    const value = text.slice(start, end);
    if (
      /[\r\n]|\{[{%#]|\[\[|^\/\/|^[a-z][a-z0-9+.-]*:/i.test(value) ||
      (padding && node.value !== value)
    )
      return;
    const path = value.split(/[?#]/, 1)[0];
    if (cursor <= start + path.length)
      return { kind: "navigation" as const, start, end: start + path.length };
  }
}

export function dashboardCursor(
  text: string,
  cursor: number,
  original?: YamlDocument,
) {
  const before = text.slice(lineStart(text, cursor), cursor);
  if (before.includes("theme")) {
    const theme = themeCursor(text, cursor);
    if (theme) return theme;
  }
  if (before.includes("navigation_path") || before.includes("back_path")) {
    const navigation = navigationCursor(text, cursor, before);
    if (navigation) return navigation;
  }
  return positionAt(
    text,
    cursor,
    (root, offset) => dashboardContext(text, root, offset),
    original,
  );
}
