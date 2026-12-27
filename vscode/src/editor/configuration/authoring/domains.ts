import { isMap, isScalar } from "yaml";

import { sectionDomain } from "../package-scope.ts";
import type { Domain } from "../paths.ts";
import { catalogDomain, platformDomains } from "./integration-scopes.ts";

const direct = new Set([
  "scene",
  "group",
  "timer",
  "counter",
  "schedule",
  "input_boolean",
  "input_button",
  "input_datetime",
  "input_number",
  "input_select",
  "input_text",
]);
const customize = new Set(["customize", "customize_domain", "customize_glob"]);

// A file containing only a directory tag can forward a complete section.
// Named entries are already a single definition, not another dictionary.
export function forwardsSection(area: string, tag: string) {
  if (area === "scene")
    return tag === "!include_dir_list" || tag === "!include_dir_merge_list";
  if (area === "frontend") return tag === "!include_dir_merge_named";
  return (
    (direct.has(area) || customize.has(area) || area === "themes") &&
    (tag === "!include_dir_named" || tag === "!include_dir_merge_named")
  );
}

// The same key inside an action or a template is unrelated to a root section.
export function configurationSections(
  root: unknown,
  emit: (domain: string, node: unknown) => void,
  container = "root",
  flow?: (domain: Domain, node: unknown) => void,
) {
  function collect(
    node: unknown,
    scope: "root" | "homeassistant" | "frontend" | "packages" | "package",
  ) {
    if (!isMap(node) || node.tag) return;
    for (const { key, value } of node.items) {
      if (!isScalar(key) || key.tag || typeof key.value !== "string") continue;
      const name = sectionDomain(key.value);
      if (scope === "packages") {
        if (isMap(value)) collect(value, "package");
        else emit("package", value);
      } else if (scope === "homeassistant") {
        if (customize.has(name)) emit(name, value);
        if (name === "packages") {
          if (isMap(value)) collect(value, "packages");
          else emit("packages", value);
        }
      } else if (scope === "frontend") {
        if (name === "themes") emit(name, value);
      } else if (
        name === "automation" ||
        name === "script" ||
        name === "template"
      )
        flow?.(name, value);
      else if (
        direct.has(name) ||
        catalogDomain(name) ||
        platformDomains.has(name)
      )
        emit(name, value);
      else if (name === "frontend" || name === "homeassistant") {
        if (isMap(value)) collect(value, name);
        else emit(name, value);
      }
    }
  }
  if (
    container === "homeassistant" ||
    container === "frontend" ||
    container === "packages"
  )
    collect(root, container);
  else if (container === "root" || container === "package")
    collect(root, "root");
}
