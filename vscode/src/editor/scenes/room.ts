import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { parseDraft, render } from "../drafts/draft.ts";
import { sceneStates } from "../drafts/scene-capture.ts";
import { primitiveText } from "../yaml/plain.ts";

type Attributes = Record<string, unknown>;
export type CurrentState = { state: string; attributes: Attributes };
export type Room = ReadonlyMap<string, CurrentState>;

// What Home Assistant can put back in a state. A scene with anything else in
// it does nothing for that.
const settable = new Set([
  "alarm_control_panel",
  "alert",
  "automation",
  "climate",
  "counter",
  "cover",
  "fan",
  "group",
  "humidifier",
  "input_boolean",
  "input_datetime",
  "input_number",
  "input_select",
  "input_text",
  "light",
  "lock",
  "media_player",
  "number",
  "remote",
  "select",
  "switch",
  "text",
  "timer",
  "vacuum",
  "water_heater",
]);

export function canBeSet(id: string) {
  return settable.has(id.split(".")[0]);
}

export function roomNow(raw: unknown): Room {
  if (!Array.isArray(raw))
    throw new Error(t("Could not read the current states."));
  const room = new Map<string, CurrentState>();
  for (const entry of raw) {
    if (!mapping(entry)) continue;
    const { entity_id: id, state, attributes } = entry;
    if (typeof id === "string" && typeof state === "string")
      room.set(id, {
        state,
        attributes: mapping(attributes) ? attributes : {},
      });
  }
  return room;
}

// Without a state of its own, there is nothing to compare or to take over.
export function hasState(now: CurrentState | undefined): now is CurrentState {
  return !!now && now.state !== "unavailable" && now.state !== "unknown";
}

function stateText(value: unknown) {
  if (typeof value === "boolean") return value ? "on" : "off";
  return primitiveText(value);
}

// Only the color of the active mode does something. The other ones are the
// same color in other words, or what the light left behind.
const colors = [
  "color_temp_kelvin",
  "color_temp",
  "hs_color",
  "xy_color",
  "rgb_color",
  "rgbw_color",
  "rgbww_color",
];

function named(id: string, entry: Attributes) {
  const { state, ...attributes } = entry;
  // Off is off, whatever a light remembers of when it was on.
  if (id.startsWith("light.") && stateText(state) === "off") return [];
  const mode = attributes.color_mode;
  if (!id.startsWith("light.") || typeof mode !== "string")
    return Object.keys(attributes);
  const active = mode === "color_temp" ? "color_temp_kelvin" : `${mode}_color`;
  return Object.keys(attributes).filter(
    (key) => !colors.includes(key) || key === active,
  );
}

function side(
  state: string | undefined,
  attributes: Attributes,
  keys: string[],
) {
  const result: Attributes = state === undefined ? {} : { state };
  for (const key of keys) {
    const value = attributes[key];
    if (value !== undefined && value !== null) result[key] = value;
  }
  return result;
}

export function sceneEntities(text: string) {
  const { entities } = parseDraft(text, "scene");
  if (!mapping(entities))
    throw new Error(t("This scene has no entities to compare."));
  return new Map(
    Object.entries(entities).map(([id, value]) => [
      id,
      mapping(value) ? value : { state: value },
    ]),
  );
}

// Home Assistant writes 21 as 21.0. The same number is no difference.
function alike(value: unknown, now: unknown) {
  const [one, other] = [value, now].map((item) =>
    typeof item === "number" || (typeof item === "string" && item.trim())
      ? Number(item)
      : NaN,
  );
  return one === other ? now : value;
}

function notCompared(id: string, entry: Attributes, current?: CurrentState) {
  const isState = typeof entry.state !== "object" || entry.state === null;
  if (!canBeSet(id) || !isState)
    return t("Not compared. A scene cannot set this.");
  if (current?.state === "unavailable")
    return t("Not compared. It is unavailable now.");
  if (!hasState(current)) return t("Not compared. It has no state now.");
}

// The scene and the room, both with only what the scene says something about.
export function besideTheRoom(text: string, room: Room) {
  const scene: string[] = [];
  const now: string[] = [];
  let compared = 0;

  for (const [id, entry] of sceneEntities(text)) {
    const current = room.get(id);
    const reason = notCompared(id, entry, current);
    if (reason || !hasState(current)) {
      // The same on both sides, so it is said and is not a difference.
      const line = `# ${id}: ${reason}\n`;
      scene.push(line);
      now.push(line);
      continue;
    }

    compared++;
    const keys = named(id, entry);
    const { state, attributes } = current;
    const wanted = Object.fromEntries(
      keys.map((key) => [key, alike(entry[key], attributes[key])]),
    );
    const said = alike(stateText(entry.state), state);
    scene.push(render({ [id]: side(stateText(said), wanted, keys) }));
    // A light that is off has no color or brightness now.
    const lit = !id.startsWith("light.") || state !== "off";
    now.push(render({ [id]: side(state, lit ? attributes : {}, keys) }));
  }
  return { scene: scene.join(""), room: now.join(""), compared };
}

// How far something is open is not in its state, and a scene without it opens
// or closes it all the way.
const positions = ["current_position", "current_tilt_position"];

// What a scene has to say to bring back how one thing is now.
export function asItIsNow(id: string, raw: unknown, entry: Attributes) {
  const captured = sceneStates(raw).get(id);
  if (captured) return captured;

  const now = roomNow(raw).get(id);
  if (!hasState(now)) return;
  const keys = new Set([
    ...named(id, entry),
    ...(id.startsWith("cover.") ? positions : []),
  ]);
  return side(now.state, now.attributes, [...keys]);
}
