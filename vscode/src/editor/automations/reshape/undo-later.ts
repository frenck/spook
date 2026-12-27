import { isMap, isScalar, type YAMLMap } from "yaml";

import type { DocumentKind } from "../../drafts/draft.ts";
import type { Rows } from "../../yaml/selected-rows.ts";
import { triggerSlots } from "../automation-rows.ts";
import type { ShapeEdit } from "./plan.ts";

const opposites: Record<string, string> = {
  turn_on: "turn_off",
  open_cover: "close_cover",
  open_valve: "close_valve",
  unlock: "lock",
};

// A scene has no way back, and stopping a script is something else.
const switched = new Set([
  ...["light", "switch", "fan", "cover", "valve", "lock", "climate"],
  ...["media_player", "input_boolean", "humidifier", "siren", "homeassistant"],
]);

// The one entity that starts this automation when it turns on. With several,
// the first to turn off would say nothing about the others.
function startedBy(root: YAMLMap) {
  const triggers = [
    ...triggerSlots(root.get("triggers", true) ?? root.get("trigger", true)),
  ];
  if (triggers.length !== 1) return;
  const [, row] = triggers[0];
  const platform = row.get("trigger") ?? row.get("platform");
  const entity = row.get("entity_id");
  if (platform !== "state" || row.get("to") !== "on") return;
  if (row.has("attribute") || typeof entity !== "string") return;
  if (/^(?:binary_sensor|input_boolean|switch)\.[a-z0-9_]+$/.test(entity))
    return entity;
}

// Turning something on is half of it. Turn it off again once the motion that
// started it is gone, or after some time.
export function undoLater(
  text: string,
  kind: DocumentKind | undefined,
  rows: Rows,
): ShapeEdit | undefined {
  const { root, list, index, indent, end } = rows;
  const [row] = rows.rows;
  if (rows.rows.length !== 1) return;
  const action = row.get("action");
  if (typeof action !== "string") return;
  const [domain, name] = action.split(".");
  const target = row.get("target", true);
  if (!switched.has(domain) || !Object.hasOwn(opposites, name)) return;
  if (!isMap(target) || !target.range) return;
  // With a wait right behind it, turning it off is likely there already.
  const next = list.items[index + 1];
  if (isMap(next) && ["delay", "wait_for_trigger"].some((key) => next.has(key)))
    return;

  const key = row.items.find(
    (item) => isScalar(item.key) && item.key.value === "target",
  )?.key;
  if (!isScalar(key) || !key.range) return;
  const copied = text
    .slice(key.range[0], target.range[1])
    .trimEnd()
    .replaceAll("\r", "");
  // An anchor cannot be defined twice.
  if (/(?:^|\s)[&#]/.test(copied)) return;

  const lead = "\n" + " ".repeat(indent);
  const entity = kind === "automation" ? startedBy(root) : undefined;
  const wait = entity
    ? [
        "- wait_for_trigger:",
        "    - trigger: state",
        "      entity_id: " + entity,
        '      to: "off"',
        '      for: "',
      ]
    : ['- delay: "'];
  return {
    start: end,
    end,
    head: lead + wait.join(lead),
    placeholder: entity ? "00:02:00" : "00:05:00",
    tail:
      '"' +
      lead +
      `- action: ${domain}.${opposites[name]}` +
      lead +
      "  " +
      copied,
    waitsFor: entity,
  };
}
