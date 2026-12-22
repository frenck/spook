import type { Entity } from "../../home/entities.ts";
import { clockTime } from "../../yaml/line-end/values.ts";

export type Value = {
  kind: "number" | "percent" | "kelvin" | "color" | "time" | "word";
  value: string;
};
export type Setting = {
  action: string;
  values: Record<string, string>;
  // The way it reads in a list of suggestions.
  label: string;
};

// Words that come with a value, and add nothing to it.
const fillers = new Set([
  ...["set", "dim", "make", "turn", "on", "to", "at", "%", "percent"],
  ...["degrees", "brightness", "position", "volume", "temperature"],
  ...["humidity", "speed", "color", "colour", "for"],
]);

// Home Assistant knows more, by their CSS names. These are the ones people say.
const colors = [
  ...["red", "orange", "yellow", "green", "blue", "purple", "pink", "white"],
  ...["cyan", "magenta", "turquoise", "violet", "gold", "indigo", "lime"],
];
const colorModes = new Set(["hs", "xy", "rgb", "rgbw", "rgbww"]);
const whites: Record<string, string> = { warm: "2700", cool: "5000" };

const amount = /^(-?\d+(?:\.\d+)?)\.?(%|k|°[cf]?|[cf])?$/;

function readings(word: string): Value[] {
  const number = amount.exec(word);
  if (number) {
    const [, value, unit] = number;
    if (unit === "%") return [{ kind: "percent", value }];
    if (unit === "k") return [{ kind: "kelvin", value }];
    return [{ kind: "number", value }];
  }
  const time = /^\d/.test(word) ? clockTime(word) : undefined;
  if (time) return [{ kind: "time", value: time }];

  return [
    ...colors
      .filter((color) => color.startsWith(word))
      .map((value): Value => ({ kind: "color", value })),
    ...Object.keys(whites)
      .filter((white) => white.startsWith(word))
      .map((white): Value => ({ kind: "kelvin", value: whites[white] })),
    { kind: "word", value: word },
  ];
}

// What the words that are not a name can mean. A word that could be the start
// of several colors gives one reading for each.
export function spokenValues(words: string[]): Value[][] {
  let result: Value[][] = [[]];
  for (const word of words) {
    if (fillers.has(word)) continue;
    const found = readings(word);
    result = result.flatMap((values) =>
      found.map((value) => [...values, value]),
    );
    // Nobody names this many values. It is not about values at all.
    if (result.length > 200) return [];
  }
  return result.filter((values) => values.length);
}

function within(value: string, min: number, max: number) {
  const number = Number(value);
  return number >= min && number <= max;
}

function lightField({ kind, value }: Value, modes: string[] | undefined) {
  if (kind === "percent" || kind === "number") {
    if (modes?.every((mode) => mode === "onoff")) return;
    if (!within(value, 0, 100)) return;
    return ["brightness_pct", value, value + "%"];
  }
  if (kind === "kelvin") {
    if (modes && !modes.includes("color_temp") && !modes.includes("rgbww"))
      return;
    if (!within(value, 1000, 10_000)) return;
    return ["color_temp_kelvin", value, value + " K"];
  }
  if (kind === "color") {
    if (modes && !modes.some((mode) => colorModes.has(mode))) return;
    return ["color_name", value, value];
  }
}

// A lamp takes a color and a brightness in one go.
function lightSetting(
  values: Value[],
  modes: string[] | undefined,
): Setting | undefined {
  const fields = values.map((value) => lightField(value, modes));
  const data: Record<string, string> = {};
  for (const field of fields) {
    if (!field || Object.hasOwn(data, field[0])) return;
    data[field[0]] = field[1];
  }
  // Home Assistant accepts one of the two.
  if (data.color_name && data.color_temp_kelvin) return;
  const label = fields.map((field) => field![2]).join(" · ");
  return { action: "light.turn_on", values: data, label };
}

const percentages: Record<string, [action: string, field: string]> = {
  cover: ["cover.set_cover_position", "position"],
  fan: ["fan.set_percentage", "percentage"],
  humidifier: ["humidifier.set_humidity", "humidity"],
  valve: ["valve.set_valve_position", "position"],
};
const options: Record<string, [action: string, field: string, list: string][]> =
  {
    climate: [
      ["climate.set_hvac_mode", "hvac_mode", "hvac_modes"],
      ["climate.set_preset_mode", "preset_mode", "preset_modes"],
    ],
    fan: [["fan.set_preset_mode", "preset_mode", "preset_modes"]],
    input_select: [["input_select.select_option", "option", "options"]],
    media_player: [["media_player.select_source", "source", "source_list"]],
    select: [["select.select_option", "option", "options"]],
  };

function optionSettings(entity: Entity, words: string[]): Setting[] {
  const domain = entity.id.split(".")[0];
  return (options[domain] ?? []).flatMap(([action, field, list]) => {
    const known =
      list === "options" ? entity.options : entity.actionOptions?.[list];
    return (known ?? []).flatMap((option) => {
      const parts = option.toLowerCase().split(/[\s_-]+/);
      if (!words.every((word) => parts.some((part) => part.startsWith(word))))
        return [];
      return [{ action, values: { [field]: option }, label: option }];
    });
  });
}

function single(entity: Entity, { kind, value }: Value): Setting | undefined {
  const domain = entity.id.split(".")[0];
  const measured = kind === "number" || kind === "percent";

  if (percentages[domain] && measured && within(value, 0, 100)) {
    const [action, field] = percentages[domain];
    return { action, values: { [field]: value }, label: value + "%" };
  }
  if (domain === "media_player" && measured && within(value, 0, 100)) {
    const level = String(Number(value) / 100);
    return {
      action: "media_player.volume_set",
      values: { volume_level: level },
      label: value + "%",
    };
  }
  if ((domain === "climate" || domain === "water_heater") && kind === "number")
    return {
      action: domain + ".set_temperature",
      values: { temperature: value },
      label: value + "°",
    };
  if ((domain === "number" || domain === "input_number") && measured) {
    const { min, max } = entity.bounds ?? { min: -Infinity, max: Infinity };
    if (!within(value, min, max)) return;
    const label = [value, entity.unit].filter(Boolean).join(" ");
    return { action: domain + ".set_value", values: { value }, label };
  }
  if (domain === "timer" && kind === "time")
    return {
      action: "timer.start",
      values: { duration: JSON.stringify(value) },
      label: value,
    };
}

// The action that gives an entity this value.
export function settingsFor(entity: Entity, words: string[]): Setting[] {
  const said = words.filter((word) => !fillers.has(word));
  if (!said.length) return [];
  const found = spokenValues(words).flatMap((values) => {
    if (entity.id.startsWith("light."))
      return lightSetting(values, entity.colorModes) ?? [];
    return values.length === 1 ? (single(entity, values[0]) ?? []) : [];
  });
  return [...found, ...optionSettings(entity, said)];
}

// Halfway "to 50%" there is no value yet, or not one that fits. Offer what
// comes before it, because VS Code stops asking once a list is empty.
export function withoutValue(query: string) {
  const rest = query
    .replace(/^\s*(?:set|dim|make)\s+(?=\S)/i, "")
    .replace(/(?<=\S)\s+(?:(?:to|at|a)\s*)?(?:-?\d\S*)?\s*$/i, "")
    .replace(/(?<=\S)\s+(?:to|at|a)$/i, "");
  return rest.trim() === query.trim() ? undefined : rest;
}
