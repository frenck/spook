import { isPair, isScalar, visit, type Scalar, type YAMLMap } from "yaml";

// A scalar somewhere in an automation or script, and the settings it is in.
export type Spot = {
  node: Scalar;
  keys: string[];
  isKey: boolean;
  start: number;
  end: number;
};

export function spotsIn(root: YAMLMap): Spot[] {
  const spots: Spot[] = [];
  visit(root, {
    Scalar(key, node, parents) {
      if (!node.range) return;
      const [start, end] = node.range;
      const above = key === "key" ? parents.slice(0, -1) : parents;
      spots.push({
        node,
        keys: keysOf(above),
        isKey: key === "key",
        start,
        end,
      });
    },
  });
  return spots;
}

export function keysOf(parents: readonly unknown[]) {
  return parents.flatMap((parent) =>
    isPair(parent) && isScalar(parent.key) ? [String(parent.key.value)] : [],
  );
}

const triggers = /^(?:triggers?|wait_for_trigger)$/;
const values =
  /(?:^|_)(?:data|data_template)$|^(?:variables|trigger_variables)$/;

// Home Assistant shows these to people, and does nothing else with them.
export function isOnlyText(keys: string[]) {
  const last = keys.at(-1) ?? "";
  if (keys[0] === "fields" && last === "name") return true;
  if (!["alias", "description", "note"].includes(last)) return false;
  return !keys.slice(0, -1).some((key) => values.test(key));
}

// Which variables a template there can use: those of the triggers, those of the
// whole run, or none at all.
export function variablesAt(keys: string[]): "triggers" | "run" | "none" {
  const inside = keys.slice(0, -1);
  const last = keys.at(-1) ?? "";
  const trigger = keys.map((key) => triggers.test(key)).lastIndexOf(true);

  // A trigger works out its own variables with nothing but what triggered it.
  if (trigger >= 0 && keys[trigger + 1] === "variables") return "none";

  // Home Assistant decides whether a step is on before it knows the variables.
  if (last === "enabled" && !inside.some((key) => values.test(key))) {
    if (trigger < 0 || trigger !== keys.length - 2) return "none";
  }
  if (keys[0] === "fields") return "none";
  return keys[0] && /^(?:triggers?|trigger_variables)$/.test(keys[0])
    ? "triggers"
    : "run";
}
