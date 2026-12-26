import { isMap, isScalar, isSeq, type Node, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import { primitiveText } from "../../yaml/plain.ts";
import { configurationSections } from "./domains.ts";
import { entity, platforms, section } from "./template-keys.ts";
import type { Analysis } from "./types.ts";

const legacy = ["trigger", "condition", "action"];
const keys = [...Object.keys(section), "use_blueprint", ...legacy];
const sensors = new Map(
  ["sensor", "binary_sensor"].map((platform) => [
    platform,
    Object.keys(entity(platform, true)),
  ]),
);

// A merge or a dynamic key can supply fields that are invisible here.
function fields(map: YAMLMap) {
  const result = new Map<string, Node>();
  for (const { key } of map.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      typeof key.value !== "string" ||
      !/^[a-zA-Z_][\w-]*$/.test(key.value) ||
      result.has(key.value)
    )
      return;
    result.set(key.value, key);
  }
  return result;
}

export function templateProblems(node: unknown): Analysis["issues"] {
  const issues: Analysis["issues"] = [];
  function warn(key: Node, message: string) {
    if (!key.range || key.range[0] === key.range[1]) return;
    const [start, end] = key.range;
    issues.push({ start, end, message });
  }
  function* rows(value: unknown, label: string) {
    if (isSeq(value) && value.tag) return;
    for (const row of isSeq(value) ? value.items : [value]) {
      if (isMap(row) && !row.tag) yield row;
      if (!isScalar(row) || row.tag) continue;
      const written = primitiveText(row.value);
      if (written !== undefined && !/\{[{%#]/.test(written))
        warn(row, t("Each {0} must be a YAML mapping.", label));
    }
  }
  function unknown(
    names: Map<string, Node>,
    key: Node,
    name: string,
    allowed: string[],
    label: string,
  ) {
    const choices = allowed.filter((k) => typo(name, k) && !names.has(k));
    const replacement =
      name === "value_template" &&
      allowed.includes("state") &&
      !names.has("state")
        ? "state"
        : choices.length === 1
          ? choices[0]
          : undefined;
    warn(
      key,
      t("Unknown {0} option.", label) +
        (replacement ? " " + t("Did you mean {0}?", `“${replacement}”`) : ""),
    );
  }
  function checkEntity(map: YAMLMap, platform: string, triggered: boolean) {
    const names = fields(map);
    if (!names) return;
    const allowed = sensors.get(platform);
    const label = t("template {0}", platform.replaceAll("_", " "));
    let invalid = false;
    for (const [name, key] of names) {
      if (
        !triggered &&
        (name === "conditions" ||
          (platform === "binary_sensor" && name === "auto_off"))
      )
        warn(
          key,
          t("“{0}” requires triggers in the same template block.", name),
        );
      else if (allowed && !allowed.includes(name)) {
        invalid = true;
        unknown(names, key, name, allowed, label);
      } else if (platform === "sensor" && name === "last_reset") {
        const state = map.get("state_class", true);
        if (
          !state ||
          (isScalar(state) &&
            !state.tag &&
            state.value !== "total" &&
            !/\{[{%#]/.test(String(state.value)))
        )
          warn(key, t("“last_reset” requires “state_class” to be “total”."));
      }
    }
    if (allowed && !invalid && !names.has("state")) {
      const first = names.get("name") ?? names.values().next().value ?? map;
      warn(first, t("This {0} needs a “state” template.", label));
    }
  }

  for (const map of rows(node, t("template block"))) {
    const names = fields(map);
    if (!names || names.has("use_blueprint") || names.has("blueprint"))
      continue;
    const triggered = names.has("triggers") || names.has("trigger");
    const hasPlatform = platforms.some((p) => names.has(p));
    for (const [name, key] of names) {
      const modern = legacy.includes(name) ? name + "s" : name;
      if (!keys.includes(name))
        unknown(names, key, name, keys, t("template block"));
      else if (modern !== name && names.has(modern))
        warn(
          key,
          t("Use only “{0}” instead of combining it with “{1}”.", modern, name),
        );
      else if (
        names.has("button") &&
        ["triggers", "trigger_variables", "actions"].includes(modern)
      )
        warn(key, t("Template buttons cannot share a block with “{0}”.", name));
      else if (
        !triggered &&
        (modern === "trigger_variables" || modern === "actions")
      )
        warn(
          key,
          t("“{0}” requires triggers in the same template block.", name),
        );
      else if (
        modern === "triggers" &&
        !hasPlatform &&
        [...names.keys()].every((k) => keys.includes(k))
      )
        warn(
          key,
          t("Add a template entity in the same block as these triggers."),
        );
      else if (platforms.includes(name))
        for (const row of rows(
          map.get(name, true),
          t("template {0}", name.replaceAll("_", " ")),
        ))
          checkEntity(row, name, triggered);
    }
  }
  return issues;
}

// Flow projection excludes inline mappings and entire blocks with references.
// Structural checks only need the surrounding keys, including in those blocks.
export function configurationTemplateProblems(
  root: unknown,
  area: string | undefined,
) {
  if (area === "template") return templateProblems(root);
  const issues: Analysis["issues"] = [];
  function collect(domain: string, value: unknown) {
    if (domain === "template")
      for (const issue of templateProblems(value)) issues.push(issue);
  }
  if (area) configurationSections(root, collect, area, collect);
  return issues;
}
