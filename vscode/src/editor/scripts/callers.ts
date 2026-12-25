import { visit } from "yaml";

import {
  cachedAnalysis,
  type ConfigurationDocument,
  configurationYaml,
} from "../configuration/sections.ts";
import { scriptTarget } from "./target.ts";

// Script actions keep the storage key after a registry rename, whereas
// script.turn_on addresses the entity. Ignore comments and match whole IDs.
const references = cachedAnalysis((doc) => {
  const tree = configurationYaml(doc);
  if (tree.errors.length || tree.warnings.length) return;
  const ids = new Set<string>();
  let uncertain = false;
  visit(tree, {
    Scalar(_, node) {
      if (typeof node.value !== "string") return;
      for (const match of node.value.matchAll(/script\.[a-z0-9_]+/g))
        ids.add(match[0]);
    },
    Map(_, owner) {
      if (
        (owner.get("action") === "script.turn_on" ||
          owner.get("service") === "script.turn_on") &&
        !scriptTarget(owner)
      )
        uncertain = true;
    },
  });
  return uncertain ? undefined : ids;
});

export function mayCallScript(
  caller: ConfigurationDocument,
  script: { key: string; ref: { id: string } },
) {
  const text = caller.getText();
  if (!text.includes("script.")) return false;
  const action = "script." + script.key;
  const entity = script.ref.id;
  if (
    !text.includes(action) &&
    !text.includes(entity) &&
    !text.includes("script.turn_on") &&
    !text.includes("\\")
  )
    return false;
  const ids = references(caller);
  return !ids || ids.has(action) || ids.has(entity);
}
