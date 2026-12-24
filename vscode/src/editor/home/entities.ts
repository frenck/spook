import { compareText } from "../../i18n.ts";
import { iconId } from "../icons/icon-catalog.ts";
import { optionAttributes } from "../completion/entity-options.ts";
import { fieldsOf } from "../completion/action-fields.ts";
import { mapping } from "../../protocol/values.ts";
import { actionMetadata } from "./action-catalog.ts";

export type Entity = {
  id: string;
  state: string;
  editable?: boolean;
  name?: string;
  unit?: string;
  icon?: string;
  changed?: string;
  updated?: string;
  deviceClass?: string;
  // The entities a group or a scene holds.
  members?: string[];
  reading?: ReturnType<typeof reading>;
  bounds?: { min: number; max: number; step?: number };
  attributeNames?: string[];
  numericAttributeNames?: string[];
  options?: string[];
  actionOptions?: Record<string, string[]>;
  // Partial lists can suggest choices but cannot rule out other values.
  incompleteOptions?: string[];
  supportedFeatures?: number;
  colorModes?: string[];
};

function property(value: unknown, key: string): unknown {
  if (mapping(value) && Object.hasOwn(value, key)) return value[key];
}

function timestamp(value: unknown) {
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
    return value;
}

function numericAttribute(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string") return false;
  const text = value.trim();
  return (
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) &&
    Number.isFinite(Number(text))
  );
}

function measured(value: unknown, min = -Infinity, max = Infinity) {
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  )
    return value;
}

export function runMode(value: unknown) {
  if (
    value === "single" ||
    value === "restart" ||
    value === "queued" ||
    value === "parallel"
  )
    return value;
}

function runCount(value: unknown, min: number) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= min)
    return value;
}

function membersOf(value: unknown) {
  const ids = typeof value === "string" ? [value] : value;
  if (!Array.isArray(ids)) return;
  return ids.filter(
    (id): id is string =>
      typeof id === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id),
  );
}

// Retain only the measurements needed for a compact preview. Attributes
// can also contain coordinates, media titles, access tokens and long lists.
function reading(id: string, attributes: Record<string, unknown>) {
  const domain = id.split(".")[0];
  switch (domain) {
    case "light":
      return {
        domain,
        brightness: measured(attributes.brightness, 0, 255),
        kelvin: measured(attributes.color_temp_kelvin, 1),
      } as const;
    case "climate":
      return {
        domain,
        current: measured(attributes.current_temperature),
        target: measured(attributes.temperature),
        low: measured(attributes.target_temp_low),
        high: measured(attributes.target_temp_high),
        humidity: measured(attributes.current_humidity, 0, 100),
      } as const;
    case "cover":
      return {
        domain,
        position: measured(attributes.current_position, 0, 100),
      } as const;
    case "fan":
      return {
        domain,
        speed: measured(attributes.percentage, 0, 100),
      } as const;
    case "automation":
    case "script":
      return {
        domain,
        triggered: timestamp(attributes.last_triggered),
        mode: runMode(attributes.mode),
        runs: runCount(attributes.current, 0),
        max: runCount(attributes.max, 1),
      } as const;
  }
}

// Keep option values literal and bounded even for very large device lists.
export function optionValues(raw: unknown) {
  if (!Array.isArray(raw)) return;
  let complete = raw.length <= 256;
  const values = new Set<string>();
  for (const value of raw.slice(0, 256)) {
    if (
      typeof value === "string" &&
      value.length <= 255 &&
      value.trim() &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\$\(|\{[{%#]|\[\[\[/u.test(value)
    )
      values.add(value);
    else complete = false;
  }
  return { values: [...values], complete };
}

export function entityCatalog(states: unknown): Entity[] {
  if (!Array.isArray(states)) return [];
  const entities: Entity[] = [];
  for (const entry of states) {
    const id = property(entry, "entity_id");
    const state = property(entry, "state");
    if (
      typeof id !== "string" ||
      !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id) ||
      typeof state !== "string"
    )
      continue;
    const entity: Entity = { id, state };
    const attributes = property(entry, "attributes");
    if (mapping(attributes)) {
      if (typeof attributes.editable === "boolean")
        entity.editable = attributes.editable;
      const deviceClass = attributes.device_class;
      if (
        typeof deviceClass === "string" &&
        /^[a-z][a-z0-9_]{0,48}$/.test(deviceClass)
      )
        entity.deviceClass = deviceClass;
      const members = membersOf(attributes.entity_id);
      if (members) entity.members = members;
      if (state !== "unavailable" && state !== "unknown") {
        const sample = reading(id, attributes);
        if (sample) entity.reading = sample;
      }
      const { min, max, step } = attributes;
      if (
        /^(input_number|number)\./.test(id) &&
        typeof min === "number" &&
        Number.isFinite(min) &&
        typeof max === "number" &&
        Number.isFinite(max) &&
        min <= max
      ) {
        entity.bounds = { min, max };
        if (typeof step === "number" && Number.isFinite(step) && step > 0)
          entity.bounds.step = step;
      }
      entity.attributeNames = Object.keys(attributes).filter((name) =>
        /^[a-zA-Z0-9_.-]+$/.test(name),
      );
      const numeric = entity.attributeNames.filter((name) =>
        numericAttribute(attributes[name]),
      );
      if (numeric.length) entity.numericAttributeNames = numeric;
      const features = attributes.supported_features;
      if (
        typeof features === "number" &&
        Number.isSafeInteger(features) &&
        features >= 0
      )
        entity.supportedFeatures = features;
      for (const key of optionAttributes(id)) {
        const choices = optionValues(attributes[key]);
        if (!choices) continue;
        if (!choices.complete) (entity.incompleteOptions ??= []).push(key);
        if (key === "options") entity.options = choices.values;
        else if (key === "supported_color_modes")
          entity.colorModes = choices.values;
        else (entity.actionOptions ??= {})[key] = choices.values;
      }
    }
    const icon = property(attributes, "icon");
    if (iconId(icon)) entity.icon = icon;
    const changed = timestamp(property(entry, "last_changed"));
    if (changed) entity.changed = changed;
    const updated = timestamp(property(entry, "last_updated"));
    if (updated && (!changed || Date.parse(updated) > Date.parse(changed)))
      entity.updated = updated;
    const name = property(attributes, "friendly_name");
    const unit = property(attributes, "unit_of_measurement");
    if (typeof name === "string" && name.trim()) entity.name = name.trim();
    if (typeof unit === "string" && unit.trim()) entity.unit = unit.trim();
    entities.push(entity);
  }
  return entities.sort((a, b) => compareText(a.id, b.id));
}

export function isEntityField(
  services: unknown,
  action: string,
  field: string,
) {
  const value = fieldsOf(services, action).get(field)?.selector;
  return mapping(value) && Object.hasOwn(value, "entity");
}

export function targetDomains(
  services: unknown,
  action: string,
  field?: string,
): string[] | undefined {
  const metadata = actionMetadata(services, action);
  const target =
    field === undefined
      ? metadata?.target
      : fieldsOf(services, action).get(field)?.selector;
  return entityDomains(target);
}

export function entityDomains(target: unknown) {
  const entity = property(target, "entity");
  const filters = property(entity, "filter") ?? entity;
  const domains = new Set<string>();
  // Filters are alternatives. A single unrestricted branch can match any domain.
  for (const filter of Array.isArray(filters) ? filters : [filters]) {
    const constraint = property(filter, "domain");
    const values = Array.isArray(constraint) ? constraint : [constraint];
    if (!values.length) return;
    for (const value of values) {
      if (typeof value !== "string" || !/^[a-z0-9_]+$/.test(value)) return;
      domains.add(value);
    }
  }
  return domains.size ? [...domains] : undefined;
}

const binary = new Set([
  "automation",
  "binary_sensor",
  "fan",
  "humidifier",
  "input_boolean",
  "light",
  "remote",
  "script",
  "siren",
  "switch",
  "update",
]);

export function stateList(entity: Entity) {
  const hvac =
    entity.id.startsWith("climate.") && entity.actionOptions?.hvac_modes;
  return {
    options: hvac || entity.options || [],
    partial: entity.incompleteOptions?.includes(
      hvac ? "hvac_modes" : "options",
    ),
  };
}

export function binaryState(entity: Entity) {
  return binary.has(entity.id.split(".")[0]);
}

export function stateChoices(entity: Entity) {
  const { options } = stateList(entity);
  const choices = new Set([entity.state, ...options]);
  if (!options.length && binaryState(entity)) {
    choices.add("on");
    choices.add("off");
  }
  return [...choices].filter(
    (choice) => choice.length > 0 && !/[\p{Cc}]/u.test(choice),
  );
}
