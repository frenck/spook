import { isMap, isScalar } from "yaml";
import type { Domain } from "../paths.ts";

const direct = new Set([
  "scene",
  "group",
  "timer",
  "counter",
  "input_boolean",
  "input_button",
  "input_datetime",
  "input_number",
  "input_select",
  "input_text",
]);
const customize = new Set(["customize", "customize_domain", "customize_glob"]);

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
      const name = key.value.split(" ")[0];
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
      else if (direct.has(name)) emit(name, value);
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
