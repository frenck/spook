import { t } from "../../../i18n.ts";

// Some selector options hold a mapping of their own, like the filter of an
// entity selector. Each of those gets a schema here. Its name has a space, so
// it can never be mistaken for a selector type.
type Schema = { options: Record<string, string>; required?: string[] };

const entityFilter = {
  domain: t("Match entities from one or more domains, such as light."),
  device_class: t("Match one or more device classes, such as motion."),
  integration: t("Match entities from this integration, such as hue."),
  supported_features: t(
    "Match entities that support a feature, such as light.LightEntityFeature.EFFECT.",
  ),
  unit_of_measurement: t("Match entities with one or more units, such as °C."),
  capabilities: t(
    "Match entities by what they can do. Map each capability attribute to a list of values.",
  ),
};

const schemas: Record<string, Schema> = {
  "entity filter": { options: entityFilter },
  "entity and device filter": {
    options: {
      ...entityFilter,
      device: t("Match the device that the entity belongs to."),
    },
  },
  "device filter": {
    options: {
      integration: t("Match devices from this integration, such as hue."),
      manufacturer: t("Match devices from this manufacturer."),
      model: t("Match devices with this model name."),
      model_id: t("Match devices with this model ID."),
    },
  },
  "object field": {
    options: {
      selector: t("Choose the input control for this field."),
      label: t("Set the name people see for this field."),
      required: t("Require a value for this field."),
      default: t("Set the value this field starts with."),
    },
    required: ["selector"],
  },
  choice: {
    options: { selector: t("Choose the input control for this choice.") },
    required: ["selector"],
  },
  "select option": {
    options: {
      label: t("Set the text people see for this option."),
      value: t("Set the value the selector returns for this option."),
    },
    required: ["label", "value"],
  },
  "unit context": {
    options: {
      filter_device_class: t("Name the field that supplies the device class."),
      filter_state_class: t("Name the field that supplies the state class."),
    },
  },
};

// How an option holds its nested mappings: one mapping, one mapping or a list
// of them, only a list, or a mapping of names that each hold one.
export type Shape = "map" | "maps" | "list" | "names";

// Stands for the mapping that names a selector, as any type can go there.
export const selectorType = "selector type";

const nested: Record<string, [schema: string, shape: Shape]> = {
  "area.entity": ["entity filter", "maps"],
  "area.device": ["device filter", "maps"],
  "floor.entity": ["entity filter", "maps"],
  "floor.device": ["device filter", "maps"],
  "target.entity": ["entity filter", "maps"],
  "target.device": ["device filter", "maps"],
  "device.entity": ["entity filter", "maps"],
  "device.filter": ["device filter", "maps"],
  "entity.filter": ["entity and device filter", "maps"],
  "entity and device filter.device": ["device filter", "map"],
  "numeric_threshold.entity": ["entity filter", "maps"],
  "numeric_threshold.number": ["number", "map"],
  "object.fields": ["object field", "names"],
  "object field.selector": [selectorType, "map"],
  "choose.choices": ["choice", "names"],
  "choice.selector": [selectorType, "map"],
  "select.options": ["select option", "list"],
  "unit_of_measurement.context": ["unit context", "map"],
};

export function nestedSchema(name: string) {
  return Object.hasOwn(schemas, name) ? schemas[name] : undefined;
}

export function nestedOption(schema: string, option: string) {
  const name = schema + "." + option;
  if (!Object.hasOwn(nested, name)) return;
  const [child, shape] = nested[name];
  return { schema: child, shape };
}
