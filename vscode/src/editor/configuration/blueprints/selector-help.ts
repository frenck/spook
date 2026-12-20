import { optionDescription } from "./selector-options.ts";

// Home Assistant selector registry. Keep legacy keys available for hover.
const types: Record<
  string,
  [description: string, options: string[], required?: string[]]
> = {
  action: ["Build a sequence of actions to run.", []],
  addon: [
    "Choose an installed app using the older selector name.",
    ["name", "slug"],
  ],
  app: ["Choose an installed Home Assistant app.", ["name", "slug"]],
  area: [
    "Choose areas such as rooms.",
    ["entity", "device", "multiple", "reorder"],
  ],
  assist_pipeline: ["Choose an Assist pipeline for voice commands.", []],
  attribute: [
    "Pick an attribute of a specific entity.",
    ["entity_id", "hide_attributes"],
    ["entity_id"],
  ],
  automation_behavior: [
    "Choose how a trigger or condition behaves.",
    ["mode", "translation_key"],
    ["mode"],
  ],
  backup_location: ["Choose where Home Assistant stores a backup.", []],
  boolean: ["Switch a true or false value on or off.", []],
  choose: [
    "Let the user choose between different input controls.",
    ["choices", "translation_key"],
    ["choices"],
  ],
  color_rgb: ["Pick a color as red, green and blue values.", []],
  color_temp: [
    "Choose a light color temperature.",
    ["unit", "min", "max", "max_mireds", "min_mireds"],
  ],
  condition: ["Build conditions to check before running actions.", []],
  config_entry: ["Choose a configured integration entry.", ["integration"]],
  constant: [
    "Supply a fixed value with a label.",
    ["label", "translation_key", "value"],
    ["value"],
  ],
  conversation_agent: [
    "Choose an agent to process conversation requests.",
    ["language"],
  ],
  country: ["Choose a country by its code.", ["countries", "no_sort"]],
  date: ["Pick a calendar date.", []],
  datetime: ["Pick a calendar date and time together.", []],
  device: [
    "Choose devices from the device registry.",
    ["integration", "manufacturer", "model", "entity", "multiple", "filter"],
  ],
  device_class: [
    "Choose a device class for an entity domain.",
    ["domain", "multiple"],
    ["domain"],
  ],
  duration: [
    "Enter a span of time using separate time units.",
    [
      "enable_day",
      "enable_second",
      "enable_millisecond",
      "allow_negative",
      "mode",
    ],
  ],
  entity: [
    "Choose entity IDs, optionally filtered by domain or device class.",
    [
      "integration",
      "domain",
      "device_class",
      "exclude_entities",
      "include_entities",
      "multiple",
      "reorder",
      "filter",
    ],
  ],
  file: ["Upload a file with an accepted format.", ["accept"], ["accept"]],
  floor: ["Choose floors from this home.", ["entity", "device", "multiple"]],
  icon: ["Pick an icon by name.", ["placeholder"]],
  label: ["Choose labels assigned to items in this home.", ["multiple"]],
  language: [
    "Choose a language by its code.",
    ["languages", "native_name", "no_sort"],
  ],
  location: [
    "Choose a point on a map and optionally a radius.",
    ["radius", "icon"],
  ],
  media: [
    "Browse media to select content for playback.",
    ["accept", "multiple", "image_upload"],
  ],
  number: [
    "Enter a number using a field or slider.",
    ["min", "max", "step", "unit_of_measurement", "mode", "translation_key"],
  ],
  numeric_threshold: [
    "Configure a numeric comparison or threshold crossing.",
    ["mode", "unit_of_measurement", "number", "entity"],
    ["mode"],
  ],
  object: [
    "Collect structured data as a mapping or a list of mappings.",
    [
      "fields",
      "multiple",
      "label_field",
      "description_field",
      "translation_key",
    ],
  ],
  qr_code: [
    "Show data as a QR code.",
    ["data", "scale", "error_correction_level"],
    ["data"],
  ],
  select: [
    "Choose from a list of predefined values.",
    ["options", "multiple", "custom_value", "mode", "translation_key", "sort"],
    ["options"],
  ],
  serial_port: [
    "Choose a serial port on the Home Assistant host.",
    ["extra_recommended_domains"],
  ],
  state: [
    "Pick a state, optionally using an entity or attribute.",
    ["entity_id", "hide_states", "attribute", "multiple"],
  ],
  state_class: [
    "Choose how sensor values contribute to statistics.",
    ["multiple", "state_classes"],
  ],
  statistic: ["Choose a statistic tracked by Home Assistant.", ["multiple"]],
  target: [
    "Choose entities, devices, areas, floors or labels as a target.",
    ["entity", "device", "primary_entities_only"],
  ],
  template: ["Write a Jinja template.", []],
  text: [
    "Enter text in a single line or a larger field.",
    ["multiline", "prefix", "suffix", "type", "autocomplete", "multiple"],
  ],
  theme: ["Choose a frontend theme.", ["include_default"]],
  time: ["Pick a time of day.", []],
  trigger: ["Build triggers that start an automation.", []],
  unit_of_measurement: [
    "Choose a unit of measurement for a sensor.",
    ["device_classes", "state_classes", "context"],
  ],
};

const legacy: Record<string, string[]> = {
  entity: ["domain", "integration", "device_class"],
  device: ["manufacturer", "model", "integration"],
  duration: ["allow_negative"],
  color_temp: ["min_mireds", "max_mireds"],
};

export function selectorHelp(selector?: string) {
  if (selector === undefined)
    return Object.entries(types).map(([name, [description, , required]]) => ({
      name,
      description:
        description +
        (required?.length ? " Requires " + required.join(", ") + "." : ""),
      required: false,
      legacy: name === "addon",
    }));
  if (!Object.hasOwn(types, selector)) return [];
  const [, options, required] = types[selector];
  return [...options, "read_only"].map((name) => ({
    name,
    description: optionDescription(selector, name),
    required: !!required?.includes(name),
    legacy: legacy[selector]?.includes(name) ?? false,
  }));
}
