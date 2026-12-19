import { iconId } from "../icons/icon-catalog.ts";
import { fieldsOf } from "../completion/action-fields.ts";
import { mapping } from "../../protocol/values.ts";
import { actionMetadata } from "./action-catalog.ts";

export type Entity = {
  id: string;
  state: string;
  name?: string;
  unit?: string;
  icon?: string;
  changed?: string;
  bounds?: { min: number; max: number; step?: number };
  attributeNames?: string[];
  options?: string[];
};

function property(value: unknown, key: string): unknown {
  if (mapping(value) && Object.hasOwn(value, key)) return value[key];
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
      if (Array.isArray(attributes.options))
        entity.options = attributes.options.filter(
          (v): v is string => typeof v === "string",
        );
    }
    const icon = property(attributes, "icon");
    if (iconId(icon)) entity.icon = icon;
    const changed = property(entry, "last_changed");
    if (typeof changed === "string" && Number.isFinite(Date.parse(changed)))
      entity.changed = changed;
    const name = property(attributes, "friendly_name");
    const unit = property(attributes, "unit_of_measurement");
    if (typeof name === "string" && name.trim()) entity.name = name.trim();
    if (typeof unit === "string" && unit.trim()) entity.unit = unit.trim();
    entities.push(entity);
  }
  return entities.sort((a, b) => a.id.localeCompare(b.id));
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

export function stateChoices(entity: Entity) {
  const choices = new Set([entity.state, ...(entity.options ?? [])]);
  if (
    !entity.options?.length &&
    (entity.state === "on" || entity.state === "off")
  ) {
    choices.add("on");
    choices.add("off");
  }
  return [...choices].filter(
    (choice) => choice.length > 0 && !/['"\\\p{Cc}]/u.test(choice),
  );
}
