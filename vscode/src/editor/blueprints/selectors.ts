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

function integration(filter: unknown, target?: Target) {
  // Older homes may have no integration metadata.
  return (
    filter === undefined ||
    !target?.integrations ||
    target.integrations.some((id) => matches(filter, id))
  );
}

// A list of filters describes alternatives. A domain from one branch cannot
// satisfy a device class or integration from a different branch.
function accepts(
  filters: unknown,
  target?: Target,
  entity?: Entity,
  device?: Target | null,
) {
  if (target?.disabled) return false;
  if (filters == null) return true;
  return (Array.isArray(filters) ? filters : [filters]).some(
    (filter) =>
      mapping(filter) &&
      matches(filter.domain, entity?.id.split(".")[0]) &&
      matches(filter.device_class, entity?.deviceClass) &&
      (filter.device === undefined ||
        device === undefined ||
        (device !== null && acceptsDevice(filter.device, device))) &&
      integration(filter.integration, target),
  );
}

export function acceptsEntity(
  settings: Record<string, unknown>,
  entity: Entity,
  target?: Target,
  device?: Target | null,
) {
  const { include_entities, exclude_entities, filter } = settings;
  return (
    matches(include_entities, entity.id) &&
    !(
      Array.isArray(exclude_entities) && exclude_entities.includes(entity.id)
    ) &&
    accepts(settings, target, entity) &&
    accepts(filter, target, entity, device)
  );
}

export function acceptsDevice(filters: unknown, target: Target) {
  if (target.disabled) return false;
  if (filters == null) return true;
  return (Array.isArray(filters) ? filters : [filters]).some(
    (filter) =>
      mapping(filter) &&
      integration(filter.integration, target) &&
      (target.manufacturer === undefined ||
        matches(filter.manufacturer, target.manufacturer)) &&
      (target.model === undefined || matches(filter.model, target.model)) &&
      (target.modelId === undefined ||
        matches(filter.model_id, target.modelId)),
  );
}
