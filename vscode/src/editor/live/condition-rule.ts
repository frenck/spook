import { locale, t } from "../../i18n.ts";
import { isEntityId, mapping } from "../../protocol/values.ts";
import { readableKey } from "../home/domain-names.ts";
import type { Entity } from "../home/entities.ts";
import { compact, targetCard } from "../hover/hover-card.ts";
import { ruleList, timeUnit } from "./rule-format.ts";

function stateReference(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^input_(?:select|text|number|boolean|datetime)\.[a-z0-9]+(?:_[a-z0-9]+)*$/.test(
      value,
    )
  );
}

// A number, or a quoted one.
function decimal(value: unknown) {
  const quoted =
    typeof value === "string" && /^[-+]?\d+(?:\.\d+)?$/.test(value);
  if (!quoted && typeof value !== "number") return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function name(id: string) {
  return readableKey(id.split(".")[1]);
}

const units = ["days", "hours", "minutes", "seconds", "milliseconds"];

function duration(value: unknown) {
  if (typeof value === "number") value = { seconds: value };
  if (typeof value === "string") {
    const time = /^(\d+):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?$/.exec(value);
    if (!time) return;
    value = {
      hours: Number(time[1]),
      minutes: Number(time[2]),
      seconds: Number(time[3] ?? 0),
    };
  }
  if (
    !mapping(value) ||
    !Object.keys(value).length ||
    Object.keys(value).some((key) => !units.includes(key))
  )
    return;
  const parts: string[] = [];
  for (const unit of units) {
    if (!Object.hasOwn(value, unit)) continue;
    const count = value[unit];
    if (typeof count !== "number" || !Number.isFinite(count) || count < 0)
      return;
    if (count) parts.push(timeUnit(count, unit.slice(0, -1)));
  }
  return ruleList(parts, "unit") || timeUnit(0, "second");
}

type Rule = {
  ids: string[];
  attribute?: string;
  match?: "all" | "any";
  // Other entities whose value the condition compares with.
  limits: string[];
  requirements: string[];
  display: (id: string, friendly?: string) => string;
};

// A sensor and its threshold helper often share the same object name.
// Keep the domain when "Room must be above Room" would be ambiguous.
function displayNames(ids: string[]): Rule["display"] {
  const owners = new Map<string, string | undefined>();
  for (const id of new Set(ids)) {
    const label = name(id);
    owners.set(label, owners.has(label) ? undefined : id);
  }
  return (id, friendly) => {
    const label = name(id);
    return owners.get(label) === id ? friendly || label : id;
  };
}

// The rules below add what the condition asks for to a rule. They say false
// for a condition they cannot put into words exactly.
function addStates(rule: Rule, config: Record<string, unknown>) {
  const states = Array.isArray(config.state) ? config.state : [config.state];
  if (!states.length) return false;

  const choices: string[] = [];
  for (const state of states) {
    if (stateReference(state)) {
      rule.limits.push(state);
      choices.push(t("the current value of {0}", rule.display(state)));
    } else if (typeof state === "string" && !/[{}\r\n]/.test(state))
      choices.push("“" + state + "”");
    else if (
      rule.attribute &&
      (typeof state === "boolean" || Number.isFinite(state))
    )
      choices.push(String(state));
    else return false;
  }

  const wanted = ruleList(choices, "disjunction");
  if (config.for === undefined) {
    rule.requirements.push(wanted);
    return true;
  }
  const period = duration(config.for);
  if (!period) return false;
  rule.requirements.push(t("{0} for {1}", wanted, period));
  return true;
}

function addBounds(rule: Rule, config: Record<string, unknown>) {
  if (config.for !== undefined || config.value_template !== undefined)
    return false;

  for (const bound of ["above", "below"]) {
    const value = config[bound];
    if (value === undefined) continue;
    const threshold = bound === "above" ? "above {0}" : "below {0}";
    // First, because a quoted decimal also looks like the ID of an entity.
    const amount = decimal(value);
    if (amount !== undefined) {
      rule.requirements.push(
        t(
          threshold,
          amount.toLocaleString(locale, {
            maximumSignificantDigits: 17,
            useGrouping: false,
          }),
        ),
      );
    } else if (isEntityId(value)) {
      rule.limits.push(value);
      rule.requirements.push(t(threshold, rule.display(value)));
    } else return false;
  }
  return true;
}

function condition(config: unknown): Rule | undefined {
  if (!mapping(config)) return;
  const ids = Array.isArray(config.entity_id)
    ? config.entity_id
    : [config.entity_id];
  if (!ids.length || !ids.every(isEntityId)) return;
  const { attribute, match } = config;
  if (
    attribute !== undefined &&
    (typeof attribute !== "string" || !/^[a-zA-Z0-9_.-]+$/.test(attribute))
  )
    return;
  if (match !== undefined && match !== "all" && match !== "any") return;

  const isState = config.condition === "state";
  if (!isState && config.condition !== "numeric_state") return;
  const references = isState
    ? [config.state].flat().filter(stateReference)
    : [config.above, config.below].filter(isEntityId);
  const rule: Rule = {
    ids,
    attribute,
    match,
    limits: [],
    requirements: [],
    display: displayNames([...ids, ...references]),
  };
  const clear = isState ? addStates(rule, config) : addBounds(rule, config);
  return clear && rule.requirements.length ? rule : undefined;
}

export function conditionEntities(config: unknown) {
  const rule = condition(config);
  return rule ? [...rule.ids, ...rule.limits] : [];
}

// Who the condition is about: one entity by its name, or how many there are.
function subjectOf({ ids, match, display }: Rule) {
  if (ids.length === 1) return display(ids[0]);

  const count = ids.length.toLocaleString(locale);
  if (match === "any") return t("At least one of {0} entities", count);
  if (ids.length === 2) return t("Both entities");
  return t("All {0} entities", count);
}

// Describe the exact subscription. Home Assistant alone decides its result.
export function conditionRule(config: unknown) {
  const rule = condition(config);
  if (!rule) return;

  const property = rule.attribute ? " · " + readableKey(rule.attribute) : "";
  return t(
    "{0} must be {1}.",
    subjectOf(rule) + property,
    ruleList(rule.requirements),
  );
}

// Compare in the units used by the condition, including raw light brightness.
// Only use measurements explicitly retained by the entity catalog.
function measurement(entity: Entity, attribute: string) {
  const sample = entity.reading;
  switch (sample?.domain) {
    case "light":
      if (attribute === "brightness") return sample.brightness?.toString();
      if (attribute === "color_temp_kelvin" && sample.kelvin !== undefined)
        return sample.kelvin + " K";
      break;
    case "climate": {
      const unit = entity.unit || "°";
      if (attribute === "current_temperature" && sample.current !== undefined)
        return sample.current.toLocaleString(locale) + unit;
      if (attribute === "temperature" && sample.target !== undefined)
        return sample.target.toLocaleString(locale) + unit;
      if (attribute === "current_humidity" && sample.humidity !== undefined)
        return sample.humidity + "%";
      break;
    }
    case "cover":
      if (attribute === "current_position" && sample.position !== undefined)
        return sample.position + "%";
      break;
    case "fan":
      if (attribute === "percentage" && sample.speed !== undefined)
        return sample.speed + "%";
      break;
    default:
      break;
  }
}

export function conditionValues(config: unknown, entities: readonly Entity[]) {
  const facts: { label: string; value: string }[] = [];
  const rule = condition(config);
  if (!rule) return facts;
  const { display } = rule;
  function add(id: string, attribute?: string) {
    const entity = entities.find((item) => item.id === id);
    if (!entity) return;
    const value = attribute
      ? measurement(entity, attribute)
      : targetCard("entity", { id }, entity).value;
    if (!value) return;
    const label = display(id, entity.name);
    facts.push({
      label: compact(
        attribute ? label + " · " + readableKey(attribute) : label,
        80,
      ),
      value: compact(value, 80),
    });
  }
  for (const id of new Set(rule.ids)) {
    add(id, rule.attribute);
    if (facts.length === 2) return facts;
  }
  for (const id of new Set(rule.limits)) {
    if (!rule.attribute && rule.ids.includes(id)) continue;
    add(id);
    if (facts.length === 2) break;
  }
  return facts;
}
