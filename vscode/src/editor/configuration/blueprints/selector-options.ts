import { t } from "../../../i18n.ts";
// Direct options of Home Assistant selectors. Qualify keys whose meaning
// depends on the selector so hover and completion can share the same help.
const descriptions: Record<string, string> = {
  read_only: t("Show the current value without allowing edits."),
  multiple: t("Allow more than one selection and return the values as a list."),
  reorder: t("Let users rearrange selections. Requires multiple to be true."),
  translation_key: t("Choose the translation key for the selector’s labels."),
  name: t("Specify the name of the app."),
  slug: t("Specify the app identifier, such as core_mosquitto."),
  entity: t(
    "Filter by entity domain, device class or integration. A list gives alternatives.",
  ),
  device: t(
    "Filter by device integration, manufacturer, model or model_id. A list gives alternatives.",
  ),
  entity_id: t("Use this entity to populate the available choices."),
  hide_attributes: t(
    "List attribute names to hide in the picker. They can still be entered manually.",
  ),
  "automation_behavior.mode": t(
    "Use trigger for first, all or each. Use condition for all or any.",
  ),
  choices: t(
    "Map each choice name to its selector. Nested choose selectors are unsupported.",
  ),
  unit: t("Use kelvin or mired for the color temperature. Defaults to mired."),
  min: t("Set the lowest allowed value, inclusive."),
  max: t("Set the highest allowed value, inclusive."),
  min_mireds: t("Set the lower limit in mireds when min is omitted."),
  max_mireds: t("Set the upper limit in mireds when max is omitted."),
  integration: t("Limit choices to a specific integration, such as mqtt."),
  label: t("Show a label for the fixed value."),
  value: t("Set the fixed value to text, an integer or a boolean."),
  language: t("Filter conversation agents by language."),
  countries: t("List the country codes to offer."),
  no_sort: t("Keep the supplied order instead of sorting the choices."),
  domain: t(
    "Restrict the available device classes to an entity domain, such as sensor.",
  ),
  manufacturer: t(
    "Match a device manufacturer. Prefer filter for new configurations.",
  ),
  model: t("Match a device model. Prefer filter for new configurations."),
  "device.entity": t(
    "Require a device with an entity matching the domain, device class or integration. A list gives alternatives.",
  ),
  "device.filter": t(
    "Match devices by integration, manufacturer, model or model_id. A list gives alternatives.",
  ),
  "device.integration": t(
    "Match devices from this integration. Prefer filter for new configurations.",
  ),
  enable_day: t("Show a days field in the duration picker."),
  enable_second: t("Show a seconds field. Enabled by default."),
  enable_millisecond: t("Show a milliseconds field for precise durations."),
  allow_negative: t(
    "Allow negative durations. Prefer mode signed for new configurations.",
  ),
  "duration.mode": t(
    "Use positive for nonnegative durations, signed for either sign or offset for a time offset.",
  ),
  "entity.integration": t(
    "Match entities from this integration. Prefer filter for new configurations.",
  ),
  "entity.domain": t(
    "Limit entities to one or more domains, such as light. Prefer filter for new configurations.",
  ),
  device_class: t(
    "Limit entities to specified device classes, such as motion. Prefer filter for new configurations.",
  ),
  exclude_entities: t("List entity IDs to leave out of the picker."),
  include_entities: t("List the only entity IDs to offer in the picker."),
  "entity.filter": t(
    "Match entities by domain, device class or integration. Each alternative can also filter its device by integration, manufacturer, model or model_id.",
  ),
  "file.accept": t(
    "Specify accepted file types as a comma-separated string of extensions or MIME types.",
  ),
  placeholder: t("Show this icon when no icon has been selected."),
  languages: t("List the language codes to offer."),
  native_name: t("Show each language’s name in that language."),
  radius: t("Let users set a radius around the selected location."),
  icon: t("Choose the icon for the location marker."),
  "media.accept": t("List the media types the picker should offer."),
  image_upload: t("Allow users to upload images. Requires accept."),
  step: t(
    "Set the increment for sliders and arrow keys. Use any or a number of at least 0.001.",
  ),
  unit_of_measurement: t("Show a unit alongside the number."),
  "number.mode": t("Choose box or slider. A slider requires both min and max."),
  "numeric_threshold.mode": t(
    "Use crossed for a threshold crossing, changed for a matching change or is for a current value.",
  ),
  "numeric_threshold.unit_of_measurement": t(
    "List units to offer for threshold values.",
  ),
  number: t("Configure the number selector for a fixed threshold."),
  "numeric_threshold.entity": t(
    "Filter entities that can supply a threshold value.",
  ),
  fields: t("Map each field name to its selector and settings."),
  label_field: t("Choose the field used as the label for each object."),
  description_field: t(
    "Choose the field used as the description for each object.",
  ),
  data: t("Specify the text to encode in the QR code."),
  scale: t("Set the display scale of the QR code."),
  error_correction_level: t(
    "Choose low, medium, quartile or high error correction for the QR code.",
  ),
  options: t("List choices as strings or as mappings with value and label."),
  custom_value: t("Allow values outside the listed options."),
  "select.mode": t("Show choices as a dropdown or a list."),
  sort: t("Sort the choices alphabetically."),
  extra_recommended_domains: t(
    "List additional integration domains to consider when recommending serial ports.",
  ),
  state_classes: t(
    "Restrict the choices to the specified sensor state classes.",
  ),
  hide_states: t("List states to hide in the picker."),
  attribute: t("Offer values of this attribute in place of entity states."),
  primary_entities_only: t("Show only primary entities when choosing targets."),
  multiline: t("Allow text to span multiple lines."),
  prefix: t("Show text before the input."),
  suffix: t("Show text after the input."),
  type: t(
    "Choose the browser input type, such as text, email or password. The returned value is a string.",
  ),
  autocomplete: t("Give the browser an autofill hint, such as email."),
  include_default: t(
    "Include the default Home Assistant theme in the choices.",
  ),
  device_classes: t("Filter units by the specified sensor device classes."),
  "unit_of_measurement.state_classes": t(
    "Filter units by the specified sensor state classes.",
  ),
  context: t(
    "Map filter_device_class or filter_state_class to the field supplying that filter.",
  ),
};

export function optionDescription(selector: string, key: string): string {
  const specific = selector + "." + key;
  if (Object.hasOwn(descriptions, specific)) return descriptions[specific];
  return Object.hasOwn(descriptions, key) ? descriptions[key] : "";
}
