import { isMap, isScalar, type Node, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import { primitiveText } from "../../yaml/plain.ts";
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
  if (type === "port") {
    // Port accepts integral floats and int()-coercible strings. Inspect the
    // spelling before trusting a number: 0123456 can be octal in YAML 1.1.
    if (value === null) return "The {0} option “{1}” needs a value.";
    const plain = node.type === "PLAIN";
    if (!plain && node.type !== "QUOTE_SINGLE" && node.type !== "QUOTE_DOUBLE")
      return;
    const text = (plain ? node.source : primitiveText(value)?.trim()) ?? "";
    if (plain && /^(?:yes|no|on|off|[+-]?0\d.*)$/i.test(text)) return;
    if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
      const port = Number(text);
      if (
        (plain || !text.includes(".")) &&
        Number.isInteger(port) &&
        port >= 1 &&
        port <= 65535
      )
        return;
    } else if (!/^[a-zA-Z][\w-]*$/.test(text)) return;
    return "The {0} option “{1}” must be a port number between 1 and 65535.";
  }
  if (value === null) {
    if (["string", "boolean", "integer", "float"].includes(type ?? ""))
      return "The {0} option “{1}” needs a value.";
    return;
  }
  // Home Assistant coerces numbers and booleans. YAML 1.1 also resolves
  // plain on/off and sexagesimal or underscored numbers differently.
  if (typeof value !== "string" || /\{[{%#]|\[\[\[/.test(value)) return;
  const text = value.trim().toLowerCase();
  if (node.type === "PLAIN" && /^(?:(yes|no|on|off)$|[-+.]?\d)/.test(text))
    return;
  if (options?.length && !options.some((v) => v.toLowerCase() === text))
    return "The {0} option “{1}” is not a supported choice.";
  if (
    type === "boolean" &&
    !/^(?:0|1|true|false|yes|no|on|off|enable|disable)$/.test(text)
  )
    return "The {0} option “{1}” must be a boolean.";
  if (type === "integer" && !/^[+-]?\p{Nd}[\p{Nd}_]*$/u.test(text))
    return "The {0} option “{1}” must be an integer.";
  if (
    type === "float" &&
    !/^[+-]?(?:[\p{Nd}_.]+(?:e[+-]?[\p{Nd}_]+)?|inf(?:inity)?|nan)$/u.test(text)
  )
    return "The {0} option “{1}” must be a number.";
}

export function integrationProblems(
  root: unknown,
  area: string,
): Analysis["issues"] {
  const issues: Analysis["issues"] = [];
  function warn(node: Node, message: string, replacement?: string) {
    if (!node.range) return;
    const [start, end] = node.range;
    if (end > start)
      issues.push({ start, end, message, ...(replacement && { replacement }) });
  }
  // Packages can supply required fields in a separate file before validation.
  const settings = isMap(root) ? root.get("homeassistant", true) : undefined;
  const standalone =
    area === "root" &&
    (settings === undefined ||
      (isMap(settings) && !settings.has("packages") && !settings.has("<<")));
  // An inherited option can collide with a correction anywhere below a merge.
  for (const { map, domain, schema } of integrationScopes(root, area, true)) {
    const keys = literalKeys(map);
    if (!keys) continue;
    const fields = Object.keys(schema.fields);
    // A fix must be unambiguous in both directions. Count quoted keys too,
    // even though only plain keys can be replaced.
    const suggested = new Map<string, string>();
    const matches = new Map<string, number>();
    if (schema.closed) {
      for (const name of keys.keys()) {
        if (Object.hasOwn(schema.fields, name)) continue;
        const choices = fields.filter((field) => typo(name, field));
        for (const field of choices)
          matches.set(field, (matches.get(field) ?? 0) + 1);
        if (
          choices.length === 1 &&
          !keys.has(choices[0]) &&
          !schema.fields[choices[0]].deprecated &&
          !/^(?:yes|no|on|off|true|false|null)$/i.test(choices[0])
        )
          suggested.set(name, choices[0]);
      }
    }
    for (const [name, { key, value }] of keys) {
      if (!Object.hasOwn(schema.fields, name)) {
        if (!schema.closed) continue;
        const replacement = suggested.get(name);
        warn(
          key,
          t("Unknown {0} option.", domain) +
            (replacement
              ? " " + t("Did you mean {0}?", `“${replacement}”`)
              : ""),
          replacement &&
            matches.get(replacement) === 1 &&
            isScalar(key) &&
            key.type === "PLAIN" &&
            /^[a-zA-Z_][\w-]*$/.test(replacement)
            ? replacement
            : undefined,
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
          t(problem, domain, name),
        );
    }
    if (!standalone) continue;
    const suggestedFields = new Set(suggested.values());
    for (const name of fields) {
      if (
        schema.fields[name].required &&
        !keys.has(name) &&
        !suggestedFields.has(name)
      )
        warn(
          keys.values().next().value?.key ?? map,
          t("The {0} option “{1}” is required.", domain, name),
        );
    }
  }
  return issues;
}
