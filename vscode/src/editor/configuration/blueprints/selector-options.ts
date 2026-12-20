// Direct options of Home Assistant selectors. Qualify keys whose meaning
// depends on the selector so hover and completion can share the same help.
const descriptions: Record<string, string> = {
  read_only: "Show the current value without allowing edits.",
  multiple: "Allow more than one selection and return the values as a list.",
  reorder: "Let users rearrange selections. Requires multiple to be true.",
  translation_key: "Choose the translation key for the selector’s labels.",
  name: "Specify the name of the app.",
  slug: "Specify the app identifier, such as core_mosquitto.",
  entity:
    "Filter by entity domain, device class or integration. A list gives alternatives.",
  device:
    "Filter by device integration, manufacturer, model or model_id. A list gives alternatives.",
  entity_id: "Use this entity to populate the available choices.",
  hide_attributes:
    "List attribute names to hide in the picker. They can still be entered manually.",
  "automation_behavior.mode":
    "Use trigger for first, all or each. Use condition for all or any.",
  choices:
    "Map each choice name to its selector. Nested choose selectors are unsupported.",
  unit: "Use kelvin or mired for the color temperature. Defaults to mired.",
  min: "Set the lowest allowed value, inclusive.",
  max: "Set the highest allowed value, inclusive.",
  min_mireds: "Set the lower limit in mireds when min is omitted.",
  max_mireds: "Set the upper limit in mireds when max is omitted.",
  integration: "Limit choices to a specific integration, such as mqtt.",
  label: "Show a label for the fixed value.",
  value: "Set the fixed value to text, an integer or a boolean.",
  language: "Filter conversation agents by language.",
  countries: "List the country codes to offer.",
  no_sort: "Keep the supplied order instead of sorting the choices.",
  domain:
    "Restrict the available device classes to an entity domain, such as sensor.",
  manufacturer:
    "Match a device manufacturer. Prefer filter for new configurations.",
  model: "Match a device model. Prefer filter for new configurations.",
  "device.entity":
    "Require a device with an entity matching the domain, device class or integration. A list gives alternatives.",
  "device.filter":
    "Match devices by integration, manufacturer, model or model_id. A list gives alternatives.",
  "device.integration":
    "Match devices from this integration. Prefer filter for new configurations.",
  enable_day: "Show a days field in the duration picker.",
  enable_second: "Show a seconds field. Enabled by default.",
  enable_millisecond: "Show a milliseconds field for precise durations.",
  allow_negative:
    "Allow negative durations. Prefer mode signed for new configurations.",
  "duration.mode":
    "Use positive for nonnegative durations, signed for either sign or offset for a time offset.",
  "entity.integration":
    "Match entities from this integration. Prefer filter for new configurations.",
  "entity.domain":
    "Limit entities to one or more domains, such as light. Prefer filter for new configurations.",
  device_class:
    "Limit entities to specified device classes, such as motion. Prefer filter for new configurations.",
  exclude_entities: "List entity IDs to leave out of the picker.",
  include_entities: "List the only entity IDs to offer in the picker.",
  "entity.filter":
    "Match entities by domain, device class or integration. Each alternative can also filter its device by integration, manufacturer, model or model_id.",
  "file.accept":
    "Specify accepted file types as a comma-separated string of extensions or MIME types.",
  placeholder: "Show this icon when no icon has been selected.",
  languages: "List the language codes to offer.",
  native_name: "Show each language’s name in that language.",
  radius: "Let users set a radius around the selected location.",
  icon: "Choose the icon for the location marker.",
  "media.accept": "List the media types the picker should offer.",
  image_upload: "Allow users to upload images. Requires accept.",
  step: "Set the increment for sliders and arrow keys. Use any or a number of at least 0.001.",
  unit_of_measurement: "Show a unit alongside the number.",
  "number.mode": "Choose box or slider. A slider requires both min and max.",
  "numeric_threshold.mode":
    "Use crossed for a threshold crossing, changed for a matching change or is for a current value.",
  "numeric_threshold.unit_of_measurement":
    "List units to offer for threshold values.",
  number: "Configure the number selector for a fixed threshold.",
  "numeric_threshold.entity":
    "Filter entities that can supply a threshold value.",
  fields: "Map each field name to its selector and settings.",
  label_field: "Choose the field used as the label for each object.",
  description_field:
    "Choose the field used as the description for each object.",
  data: "Specify the text to encode in the QR code.",
  scale: "Set the display scale of the QR code.",
  error_correction_level:
    "Choose low, medium, quartile or high error correction for the QR code.",
  options: "List choices as strings or as mappings with value and label.",
  custom_value: "Allow values outside the listed options.",
  "select.mode": "Show choices as a dropdown or a list.",
  sort: "Sort the choices alphabetically.",
  extra_recommended_domains:
    "List additional integration domains to consider when recommending serial ports.",
  state_classes: "Restrict the choices to the specified sensor state classes.",
  hide_states: "List states to hide in the picker.",
  attribute: "Offer values of this attribute in place of entity states.",
  primary_entities_only: "Show only primary entities when choosing targets.",
  multiline: "Allow text to span multiple lines.",
  prefix: "Show text before the input.",
  suffix: "Show text after the input.",
  type: "Choose the browser input type, such as text, email or password. The returned value is a string.",
  autocomplete: "Give the browser an autofill hint, such as email.",
  include_default: "Include the default Home Assistant theme in the choices.",
  device_classes: "Filter units by the specified sensor device classes.",
  "unit_of_measurement.state_classes":
    "Filter units by the specified sensor state classes.",
  context:
    "Map filter_device_class or filter_state_class to the field supplying that filter.",
};

export function optionDescription(selector: string, key: string): string {
  const specific = selector + "." + key;
  if (Object.hasOwn(descriptions, specific)) return descriptions[specific];
  return Object.hasOwn(descriptions, key) ? descriptions[key] : "";
}
