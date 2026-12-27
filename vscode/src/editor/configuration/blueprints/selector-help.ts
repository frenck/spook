import { t } from "../../../i18n.ts";
import { nestedSchema } from "./selector-nested.ts";
import { optionDescription } from "./selector-options.ts";

// Home Assistant selector registry. Keep legacy keys available for hover.
const types: Record<
  string,
  [description: string, options: string[], required?: string[]]
> = {
  action: [t("Build a sequence of actions to run."), []],
  addon: [
    t("Choose an installed app using the older selector name."),
    ["name", "slug"],
  ],
  app: [t("Choose an installed Home Assistant app."), ["name", "slug"]],
  area: [
    t("Choose areas such as rooms."),
    ["entity", "device", "multiple", "reorder"],
  ],
  assist_pipeline: [t("Choose an Assist pipeline for voice commands."), []],
  attribute: [
    t("Pick an attribute of a specific entity."),
    ["entity_id", "hide_attributes"],
    ["entity_id"],
  ],
  automation_behavior: [
    t("Choose how a trigger or condition behaves."),
    ["mode", "translation_key"],
    ["mode"],
  ],
  backup_location: [t("Choose where Home Assistant stores a backup."), []],
  boolean: [t("Switch a true or false value on or off."), []],
  choose: [
    t("Let the user choose between different input controls."),
    ["choices", "translation_key"],
    ["choices"],
  ],
  color_rgb: [t("Pick a color as red, green and blue values."), []],
  color_temp: [
    t("Choose a light color temperature."),
    ["unit", "min", "max", "max_mireds", "min_mireds"],
  ],
  condition: [t("Build conditions to check before running actions."), []],
  config_entry: [t("Choose a configured integration entry."), ["integration"]],
  constant: [
    t("Supply a fixed value with a label."),
    ["label", "translation_key", "value"],
    ["value"],
  ],
  conversation_agent: [
    t("Choose an agent to process conversation requests."),
    ["language"],
  ],
  country: [t("Choose a country by its code."), ["countries", "no_sort"]],
  date: [t("Pick a calendar date."), []],
  datetime: [t("Pick a calendar date and time together."), []],
  device: [
    t("Choose devices from the device registry."),
    ["integration", "manufacturer", "model", "entity", "multiple", "filter"],
  ],
  device_class: [
    t("Choose a device class for an entity domain."),
    ["domain", "multiple"],
    ["domain"],
  ],
  duration: [
    t("Enter a span of time using separate time units."),
    [
      "enable_day",
      "enable_second",
      "enable_millisecond",
      "allow_negative",
      "mode",
    ],
  ],
  entity: [
    t("Choose entity IDs, optionally filtered by domain or device class."),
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
  file: [t("Upload a file with an accepted format."), ["accept"], ["accept"]],
  floor: [t("Choose floors from this home."), ["entity", "device", "multiple"]],
  icon: [t("Pick an icon by name."), ["placeholder"]],
  label: [t("Choose labels assigned to items in this home."), ["multiple"]],
  language: [
    t("Choose a language by its code."),
    ["languages", "native_name", "no_sort"],
  ],
  location: [
    t("Choose a point on a map and optionally a radius."),
    ["radius", "icon"],
  ],
  media: [
    t("Browse media to select content for playback."),
    ["accept", "multiple", "image_upload"],
  ],
  number: [
    t("Enter a number using a field or slider."),
    ["min", "max", "step", "unit_of_measurement", "mode", "translation_key"],
  ],
  numeric_threshold: [
    t("Configure a numeric comparison or threshold crossing."),
    ["mode", "unit_of_measurement", "number", "entity"],
    ["mode"],
  ],
  object: [
    t("Collect structured data as a mapping or a list of mappings."),
    [
      "fields",
      "multiple",
      "label_field",
      "description_field",
      "translation_key",
    ],
  ],
  qr_code: [
    t("Show data as a QR code."),
    ["data", "scale", "error_correction_level"],
    ["data"],
  ],
  select: [
    t("Choose from a list of predefined values."),
    ["options", "multiple", "custom_value", "mode", "translation_key", "sort"],
    ["options"],
  ],
  serial_port: [
    t("Choose a serial port on the Home Assistant host."),
    ["extra_recommended_domains"],
  ],
  state: [
    t("Pick a state, optionally using an entity or attribute."),
    ["entity_id", "hide_states", "attribute", "multiple"],
  ],
  state_class: [
    t("Choose how sensor values contribute to statistics."),
    ["multiple", "state_classes"],
  ],
  statistic: [t("Choose a statistic tracked by Home Assistant."), ["multiple"]],
  target: [
    t("Choose entities, devices, areas, floors or labels as a target."),
    ["entity", "device", "primary_entities_only"],
  ],
  template: [t("Write a Jinja template."), []],
  text: [
    t("Enter text in a single line or a larger field."),
    ["multiline", "prefix", "suffix", "type", "autocomplete", "multiple"],
  ],
  theme: [t("Choose a frontend theme."), ["include_default"]],
  time: [t("Pick a time of day."), []],
  trigger: [t("Build triggers that start an automation."), []],
  unit_of_measurement: [
    t("Choose a unit of measurement for a sensor."),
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
        (required?.length ? " " + t("Requires {0}.", required.join(", ")) : ""),
      required: false,
      legacy: name === "addon",
    }));

  const nested = nestedSchema(selector);
  if (nested)
    return Object.entries(nested.options).map(([name, description]) => ({
      name,
      description,
      required: nested.required?.includes(name) ?? false,
      legacy: false,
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
