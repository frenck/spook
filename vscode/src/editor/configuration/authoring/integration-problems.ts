import { isMap, isScalar, type Node, type YAMLMap } from "yaml";
import { typo } from "../../validation/input-schema.ts";
import { integrationScopes } from "./integration-scopes.ts";
import type { Analysis } from "./types.ts";

function literalKeys(map: YAMLMap) {
  const keys = new Map<string, { key: Node; value: unknown }>();
  for (const { key, value } of map.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      key.anchor ||
      typeof key.value !== "string" ||
      !/^[a-zA-Z_][\w-]*$/.test(key.value) ||
      keys.has(key.value)
    )
      return;
    keys.set(key.value, { key, value });
  }
  return keys;
}

function invalid(node: unknown, type?: string, options?: readonly string[]) {
  if (!isScalar(node) || node.tag || node.anchor) return;
  const value = node.value;
  if (value === null) {
    if (["string", "boolean", "integer", "float"].includes(type ?? ""))
      return "needs a value";
    return;
  }
  // Home Assistant coerces numbers and booleans. YAML 1.1 also resolves
  // plain on/off and sexagesimal or underscored numbers differently.
  if (typeof value !== "string" || /\{[{%#]|\[\[\[/.test(value)) return;
  const text = value.trim().toLowerCase();
  if (node.type === "PLAIN" && /^(?:(yes|no|on|off)$|[-+.]?\d)/.test(text))
    return;
  if (options?.length && !options.some((v) => v.toLowerCase() === text))
    return "is not a supported choice";
  if (
    type === "boolean" &&
    !/^(?:0|1|true|false|yes|no|on|off|enable|disable)$/.test(text)
  )
    return "must be a boolean";
  if (type === "integer" && !/^[+-]?\p{Nd}[\p{Nd}_]*$/u.test(text))
    return "must be an integer";
  if (
    type === "float" &&
    !/^[+-]?(?:[\p{Nd}_.]+(?:e[+-]?[\p{Nd}_]+)?|inf(?:inity)?|nan)$/u.test(text)
  )
    return "must be a number";
}

export function integrationProblems(
  root: unknown,
  area: string,
): Analysis["issues"] {
  const issues: Analysis["issues"] = [];
  function warn(node: Node, message: string) {
    if (!node.range) return;
    const [start, end] = node.range;
    if (end > start) issues.push({ start, end, message });
  }
  // Packages can supply required fields in a separate file before validation.
  const settings = isMap(root) ? root.get("homeassistant", true) : undefined;
  const standalone =
    area === "root" &&
    (settings === undefined ||
      (isMap(settings) && !settings.has("packages") && !settings.has("<<")));
  for (const { map, domain, schema } of integrationScopes(root, area)) {
    if (map.tag || map.anchor) continue;
    const keys = literalKeys(map);
    if (!keys) continue;
    const fields = Object.keys(schema.fields);
    const suggested = new Set<string>();
    for (const [name, { key, value }] of keys) {
      if (!Object.hasOwn(schema.fields, name)) {
        if (!schema.closed) continue;
        const choices = fields.filter(
          (field) => !keys.has(field) && typo(name, field),
        );
        const replacement = choices.length === 1 ? choices[0] : undefined;
        if (replacement) suggested.add(replacement);
        warn(
          key,
          `Unknown ${domain} option.` +
            (replacement ? ` Did you mean “${replacement}”?` : ""),
        );
        continue;
      }
      // The bundled platform list excludes valid custom integrations.
      if (name === "platform" && !schema.closed) continue;
      const field = schema.fields[name];
      if (name === "platform" || field.list || field.named) continue;
      const problem = invalid(value, field.type, field.options);
      if (problem && isScalar(value))
        warn(
          value.range?.[0] === value.range?.[1] ? key : value,
          `The ${domain} option “${name}” ${problem}.`,
        );
    }
    if (!standalone) continue;
    for (const name of fields) {
      if (
        schema.fields[name].required &&
        !keys.has(name) &&
        !suggested.has(name)
      )
        warn(
          keys.values().next().value?.key ?? map,
          `The ${domain} option “${name}” is required.`,
        );
    }
  }
  return issues;
}
