import { mapping } from "../../protocol/values.ts";
import type { Entity } from "../home/entities.ts";
import type { Target } from "./target-registry.ts";

export type Match = "yes" | "no" | "unknown";

function matches(
  value: unknown,
  evidence: string[],
  pattern = /^[a-z0-9_]+$/,
): Match {
  const options = Array.isArray(value) ? value : [value];
  if (
    !options.length ||
    !evidence.length ||
    !options.every(
      (option) => typeof option === "string" && pattern.test(option),
    )
  )
    return "unknown";
  return evidence.some((item) => options.includes(item)) ? "yes" : "no";
}

const isMask = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function features(value: unknown, supported?: number): Match {
  if (
    !Array.isArray(value) ||
    !value.length ||
    supported === undefined ||
    !Number.isSafeInteger(supported) ||
    supported < 0 ||
    !value.every(isMask)
  )
    return "unknown";
  // Home Assistant combines required flags into each mask before sending it.
  // Any one complete mask suffices. Avoid truncating flags to 32 bits.
  return value.some(
    (mask) => (BigInt(supported) & BigInt(mask)) === BigInt(mask),
  )
    ? "yes"
    : "no";
}

// A media player reports what it can do right now. Pause and seek come and go
// with what is playing, so their absence says nothing about the device.
function entityFeatures(value: unknown, { id, supportedFeatures }: Entity) {
  const match = features(value, supportedFeatures);
  return match === "no" && id.startsWith("media_player.") ? "unknown" : match;
}

function branch(filter: unknown, state: Entity, entry?: Target): Match {
  if (!mapping(filter)) return "unknown";
  let result: Match = "yes";
  for (const [key, value] of Object.entries(filter)) {
    let match: Match;
    switch (key) {
      case "domain":
        match = matches(value, [state.id.split(".")[0]]);
        break;
      case "device_class":
        match = matches(value, state.deviceClass ? [state.deviceClass] : []);
        break;
      case "integration":
        match = matches(
          value,
          entry?.id === state.id ? (entry.integrations ?? []) : [],
        );
        break;
      case "supported_features":
        match = entityFeatures(value, state);
        break;
      case "include_entities":
        match = matches(value, [state.id], /^[a-z0-9_]+\.[a-z0-9_]+$/);
        break;
      case "exclude_entities":
        match = matches(value, [state.id], /^[a-z0-9_]+\.[a-z0-9_]+$/);
        if (match === "yes") return "no";
        if (match === "no") continue;
        break;
      case "multiple":
      case "read_only":
      case "reorder":
        continue;
      default:
        match = "unknown";
    }
    if (match === "no") return "no";
    if (match === "unknown") result = "unknown";
  }
  return result;
}

// A target lists alternative filters directly. An entity selector can also
// constrain every alternative with its own legacy fields and allowlist.
export function entityMatch(
  target: unknown,
  state: Entity,
  entry?: Target,
): Match {
  if (!mapping(target)) return "unknown";
  const { entity } = target;
  let common: Match = "yes";
  let filters = entity;
  if (mapping(entity) && Object.hasOwn(entity, "filter")) {
    const { filter, ...settings } = entity;
    common = branch(settings, state, entry);
    if (common === "no") return "no";
    filters = filter;
  }
  const alternatives = Array.isArray(filters) ? filters : [filters];
  if (!alternatives.length) return "unknown";
  let result: Match = "no";
  for (const filter of alternatives) {
    const match = branch(filter, state, entry);
    if (match === "yes") return common;
    if (match === "unknown") result = "unknown";
  }
  return result;
}

// Service fields use a different filter schema from entity selectors. Only
// reject a field for a single recognized constraint with complete evidence.
export function fieldMatch(filter: unknown, state: Entity): Match {
  if (!mapping(filter) || Object.keys(filter).length !== 1) return "unknown";
  if (Object.hasOwn(filter, "supported_features"))
    return entityFeatures(filter.supported_features, state);

  const { attribute } = filter;
  if (
    !mapping(attribute) ||
    Object.keys(attribute).length !== 1 ||
    !Array.isArray(attribute.supported_color_modes) ||
    !state.colorModes?.length ||
    state.incompleteOptions?.includes("supported_color_modes") ||
    state.colorModes.includes("unknown")
  )
    return "unknown";
  return matches(attribute.supported_color_modes, state.colorModes);
}
