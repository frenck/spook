import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

function literalMap(node: unknown): node is YAMLMap {
  if (!isMap(node) || node.tag) return false;
  const keys = new Set<string>();
  for (const { key } of node.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      typeof key.value !== "string" ||
      key.value === "<<" ||
      keys.has(key.value)
    )
      return false;
    keys.add(key.value);
  }
  return true;
}

// The entity ID can change independently of the direct script action name.
export function scriptTarget(step: YAMLMap): string | undefined {
  if (
    !literalMap(step) ||
    step.has("action") === step.has("service") ||
    step.has("service_template") ||
    step.has("data_template")
  )
    return;
  const action = step.get(step.has("action") ? "action" : "service", true);
  if (!isScalar(action) || action.tag || action.value !== "script.turn_on")
    return;

  const owners = [step];
  for (const key of ["target", "data"]) {
    if (!step.has(key)) continue;
    const owner = step.get(key, true);
    // A blank data header during editing cannot introduce a second target.
    if (
      key === "data" &&
      isScalar(owner) &&
      !owner.tag &&
      !owner.anchor &&
      owner.range &&
      owner.range[0] === owner.range[1]
    )
      continue;
    if (!literalMap(owner)) return;
    if (
      key === "target" &&
      (owner.items.length !== 1 || !owner.has("entity_id"))
    )
      return;
    owners.push(owner);
  }
  let target: string | undefined;
  for (const owner of owners) {
    if (
      ["device_id", "area_id", "floor_id", "label_id", "exclude"].some((key) =>
        owner.has(key),
      )
    )
      return;
    if (!owner.has("entity_id")) continue;
    if (target) return;
    const ids = owner.get("entity_id", true);
    if (isSeq(ids) && (ids.tag || ids.items.length !== 1)) return;
    const id = isSeq(ids) ? ids.items[0] : ids;
    if (
      !isScalar(id) ||
      id.tag ||
      typeof id.value !== "string" ||
      !/^script\.[a-z0-9_]+$/.test(id.value)
    )
      return;
    target = id.value;
  }
  return target;
}
