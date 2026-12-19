import { mapping } from "../../protocol/values.ts";
import { readableKey } from "../home/domain-names.ts";

// Describe the exact subscription. Home Assistant alone decides its result.
export function conditionRule(config: unknown) {
  if (!mapping(config)) return;
  const ids = Array.isArray(config.entity_id)
    ? config.entity_id
    : [config.entity_id];
  if (
    !ids.length ||
    !ids.every(
      (id) => typeof id === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id),
    )
  )
    return;
  const subject =
    ids.length === 1
      ? readableKey(ids[0].split(".")[1])
      : ids.length === 2
        ? "Both entities"
        : "All " + ids.length + " entities";
  if (config.condition === "state" && typeof config.state === "string")
    return subject + " must be “" + config.state + "”.";
  if (config.condition !== "numeric_state") return;
  const requirements = [];
  if (typeof config.above === "number")
    requirements.push("above " + config.above);
  if (typeof config.below === "number")
    requirements.push("below " + config.below);
  if (requirements.length)
    return subject + " must be " + requirements.join(" and ") + ".";
}
