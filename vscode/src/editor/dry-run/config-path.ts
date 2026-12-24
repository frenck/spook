import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { stepLabel } from "../runs/step-labels.ts";
import { placeOf } from "./facts.ts";

type Config = Record<string, unknown>;

// Home Assistant takes one item for a list of one.
function item(list: unknown, index: string) {
  return (Array.isArray(list) ? list : list == null ? [] : [list])[
    Number(index)
  ];
}

// The older names, and `and:` for a condition with conditions.
const alsoCalled: Record<string, string[]> = {
  action: ["actions"],
  condition: ["conditions"],
  conditions: ["and", "or", "not"],
};

// What the YAML has at a path of a trace, like action/2/choose/0/conditions/1.
export function nodeAt(config: Config, path: string): unknown {
  let node: unknown = config;
  let before = "";
  for (const part of path.split("/")) {
    if (/^\d+$/.test(part)) node = item(node, part);
    // The conditions of an `if` are in it, without a name of their own.
    else if (part !== "condition" || before !== "if") {
      if (!mapping(node)) return;
      const holder = node;
      const name = [part, ...(alsoCalled[part] ?? [])].find((key) =>
        Object.hasOwn(holder, key),
      );
      node = name && holder[name];
    }
    before = part;
  }
  return node;
}

// How a step is called in a sentence. Without its YAML, like in a blueprint,
// that is its number. One in a script that is called says which script.
export function stepName(
  config: Config,
  path: string,
  nameOf: (id: string) => string,
) {
  const { script } = placeOf(path);
  const label = script ? undefined : stepLabel(config, path);
  if (label) return label;
  const number = (script?.path ?? path)
    .split("/")
    .filter((part) => /^\d+$/.test(part))
    .map((part) => Number(part) + 1)
    .join(".");
  if (!script) return t("Step {0}", number);
  const name = nameOf(script.id);
  return number ? t("Step {0} of the script {1}", number, name) : name;
}
