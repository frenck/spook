import { isMap } from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { parseYaml } from "../yaml/parse.ts";
import { documentText } from "../yaml/write.ts";
import { parseDraft } from "./draft.ts";

// Lights often report several conversions of one color. Home Assistant
// reproduces only the attribute corresponding to the active color mode.
const channels = {
  rgb: [255, 255, 255],
  rgbw: [255, 255, 255, 255],
  rgbww: [255, 255, 255, 255, 255],
  xy: [1, 1],
  hs: [360, 100],
};

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && value >= min && value <= max;
}

function lightAttributes(attributes: Record<string, unknown>) {
  const { brightness, color_mode: mode, color_temp_kelvin } = attributes;
  const result: Record<string, unknown> = {};
  if (inRange(brightness, 0, 255) && Number.isInteger(brightness))
    result.brightness = brightness;
  if (mode === "white" && result.brightness !== undefined)
    return { ...result, color_mode: mode };
  if (
    mode === "color_temp" &&
    Number.isSafeInteger(color_temp_kelvin) &&
    Number(color_temp_kelvin) > 0
  )
    return { ...result, color_mode: mode, color_temp_kelvin };
  if (typeof mode === "string" && Object.hasOwn(channels, mode)) {
    const limits = channels[mode as keyof typeof channels];
    const key = mode + "_color";
    const color = attributes[key];
    if (
      Array.isArray(color) &&
      color.length === limits.length &&
      limits.every(
        (max, index) =>
          inRange(color[index], 0, max) &&
          (max !== 255 || Number.isInteger(color[index])),
      )
    )
      return { ...result, color_mode: mode, [key]: color };
  }
  return result;
}

export function sceneStates(raw: unknown) {
  const states = new Map<string, Record<string, unknown>>();
  if (!Array.isArray(raw))
    throw new Error(t("Could not read the current states."));
  for (const entry of raw) {
    if (!mapping(entry)) continue;
    const { entity_id: id, state, attributes } = entry;
    if (
      typeof id !== "string" ||
      !/^(?:switch|light)\.[a-z0-9_]+$/.test(id) ||
      (state !== "on" && state !== "off")
    )
      continue;
    states.set(
      id,
      state === "on" && id.startsWith("light.") && mapping(attributes)
        ? { state, ...lightAttributes(attributes) }
        : { state },
    );
  }
  return states;
}

export function mergeScene(
  text: string,
  captured: ReturnType<typeof sceneStates>,
) {
  parseDraft(text, "scene");
  const document = parseYaml(text);
  const entities = document.get("entities", true);
  if (!isMap(entities))
    throw new Error(
      t("Add an entities mapping to this scene before capturing states."),
    );
  if (!entities.items.length) entities.flow = false;
  for (const [id, state] of captured)
    entities.set(id, document.createNode(state));
  return documentText(document, { lineWidth: 0 });
}
