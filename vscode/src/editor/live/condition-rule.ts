import { locale, t } from "../../i18n.ts";
import { ruleList, timeUnit } from "./rule-format.ts";
import { mapping } from "../../protocol/values.ts";
import { readableKey } from "../home/domain-names.ts";
import type { Entity } from "../home/entities.ts";
import { compact, targetCard } from "../hover/hover-card.ts";

function entityId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value);
}

function stateReference(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^input_(?:select|text|number|boolean|datetime)\.[a-z0-9]+(?:_[a-z0-9]+)*$/.test(
      value,
    )
  );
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

function condition(config: unknown) {
  if (!mapping(config)) return;
  const ids = Array.isArray(config.entity_id)
    ? config.entity_id
    : [config.entity_id];
  if (!ids.length || !ids.every(entityId)) return;
  const { attribute, match } = config;
  if (
    attribute !== undefined &&
    (typeof attribute !== "string" || !/^[a-zA-Z0-9_.-]+$/.test(attribute))
  )
    return;
  if (match !== undefined && match !== "all" && match !== "any") return;
  // A sensor and its threshold helper often share the same object name.
  // Keep the domain when "Room must be above Room" would be ambiguous.
  const references =
    config.condition === "state"
      ? [config.state].flat().filter(stateReference)
      : [config.above, config.below].filter(entityId);
  const owners = new Map<string, string | undefined>();
  for (const id of new Set([...ids, ...references])) {
    const label = name(id);
    owners.set(label, owners.has(label) ? undefined : id);
  }
  function display(id: string, friendly?: string) {
    const label = name(id);
    return owners.get(label) === id ? friendly || label : id;
  }
  const limits: string[] = [];
  const requirements: string[] = [];
  if (config.condition === "state") {
    const states = Array.isArray(config.state) ? config.state : [config.state];
    if (!states.length) return;
    const choices: string[] = [];
    for (const state of states) {
      if (stateReference(state)) {
        limits.push(state);
        choices.push(t("the current value of {0}", display(state)));
      } else if (typeof state === "string" && !/[{}\r\n]/.test(state))
        choices.push("“" + state + "”");
      else if (
        attribute &&
        (typeof state === "boolean" || Number.isFinite(state))
      )
        choices.push(String(state));
      else return;
    }
    let result = ruleList(choices, "disjunction");
    if (config.for !== undefined) {
      const period = duration(config.for);
      if (!period) return;
      result = t("{0} for {1}", result, period);
    }
    requirements.push(result);
  } else if (config.condition === "numeric_state") {
    if (config.for !== undefined || config.value_template !== undefined) return;
    for (const bound of ["above", "below"]) {
      const value = config[bound];
      if (value === undefined) continue;
      const threshold = bound === "above" ? "above {0}" : "below {0}";
      // A quoted decimal also matches the general domain.object pattern.
      if (
        typeof value === "string" &&
        /^[-+]?\d+(?:\.\d+)?$/.test(value) &&
        Number.isFinite(Number(value))
      ) {
        requirements.push(
          t(
            threshold,
            Number(value).toLocaleString(locale, {
              maximumSignificantDigits: 17,
              useGrouping: false,
            }),
          ),
        );
      } else if (entityId(value)) {
        limits.push(value);
        requirements.push(t(threshold, display(value)));
      } else if (typeof value === "number" && Number.isFinite(value)) {
        requirements.push(
          t(
            threshold,
            Number(value).toLocaleString(locale, {
              maximumSignificantDigits: 17,
              useGrouping: false,
            }),
          ),
        );
      } else return;
    }
  }
  if (requirements.length)
    return { ids, attribute, match, limits, requirements, display };
}

export function conditionEntities(config: unknown) {
  const rule = condition(config);
  return rule ? [...rule.ids, ...rule.limits] : [];
}

// Describe the exact subscription. Home Assistant alone decides its result.
export function conditionRule(config: unknown) {
  const rule = condition(config);
  if (!rule) return;
  const { ids, attribute, match, requirements } = rule;
  const subject =
    ids.length === 1
      ? rule.display(ids[0])
      : match === "any"
        ? t("At least one of {0} entities", ids.length.toLocaleString(locale))
        : ids.length === 2
          ? t("Both entities")
          : t("All {0} entities", ids.length.toLocaleString(locale));
  const property = attribute ? " · " + readableKey(attribute) : "";
  return t("{0} must be {1}.", subject + property, ruleList(requirements));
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
