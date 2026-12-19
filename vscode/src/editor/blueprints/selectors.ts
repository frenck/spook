import { mapping } from "../../protocol/values.ts";
import type { Entity } from "../home/entities.ts";
import type { Target } from "../targets/target-registry.ts";

function matches(filter: unknown, value?: string) {
  return (
    filter === undefined ||
    (Array.isArray(filter)
      ? !filter.length || filter.includes(value)
      : filter === value)
  );
}

// A list of filters describes alternatives. A domain from one branch cannot
// satisfy a device class or integration from a different branch.
function accepts(filters: unknown, target?: Target, entity?: Entity) {
  if (target?.disabled) return false;
  if (filters == null) return true;
  return (Array.isArray(filters) ? filters : [filters]).some(
    (filter) =>
      mapping(filter) &&
      matches(filter.domain, entity?.id.split(".")[0]) &&
      matches(filter.device_class, entity?.deviceClass) &&
      // Older homes may have no integration metadata.
      (filter.integration === undefined ||
        !target?.integrations ||
        target.integrations.some((id) => matches(filter.integration, id))),
  );
}

export function acceptsEntity(
  settings: Record<string, unknown>,
  entity: Entity,
  target?: Target,
) {
  const { include_entities, exclude_entities, filter } = settings;
  return (
    matches(include_entities, entity.id) &&
    !(
      Array.isArray(exclude_entities) && exclude_entities.includes(entity.id)
    ) &&
    accepts(settings, target, entity) &&
    accepts(filter, target, entity)
  );
}

export function acceptsDevice(filters: unknown, target: Target) {
  return accepts(filters, target);
}
