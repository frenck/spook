import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { BlueprintInput, InstalledBlueprint } from "./catalog.ts";

type Issue = { start: number; end: number; message: string; code: string };

function plainMap(node: unknown): node is YAMLMap {
  return isMap(node) && !node.tag && !node.anchor && !node.has("<<");
}

function literal(node: Node) {
  let safe = true;
  visit(node, {
    Node(_, part) {
      if (
        isAlias(part) ||
        part.tag ||
        part.anchor ||
        (isMap(part) && part.has("<<")) ||
        (isScalar(part) &&
          typeof part.value === "string" &&
          /\{[{%#]/.test(part.value))
      ) {
        safe = false;
        return visit.BREAK;
      }
    },
  });
  return safe;
}

function checkNumber(value: unknown, settings: Record<string, unknown>) {
  // Home Assistant coerces numbers with float(), including numeric strings.
  if (typeof value === "boolean") return;
  if (typeof value === "string") {
    const raw = value.trim();
    if (
      /^(?:on|off|yes|no|true|false|[-+]?(?:\.?inf(?:inity)?|\.?nan))$/i.test(
        raw,
      ) ||
      /[^\x00-\x7f]/.test(raw)
    )
      return;
    if (!raw) return t("Enter a number.");
    value = Number(raw.replace(/(?<=\d)_(?=\d)/g, ""));
  }
  if (typeof value !== "number" || Number.isNaN(value))
    return t("Enter a number.");
  if (typeof settings.min === "number" && value < settings.min)
    return t("The number is below the minimum for this input.");
  if (typeof settings.max === "number" && value > settings.max)
    return t("The number is above the maximum for this input.");
}

const registrySelectors = new Set(["device", "area", "floor", "label"]);

export function check(
  type: string,
  settings: Record<string, unknown>,
  value: unknown,
) {
  if (type === "number") return checkNumber(value, settings);
  if (type === "boolean") {
    // BooleanSelector coerces arbitrary strings by truthiness. Avoid claiming
    // familiar spellings or numeric values are invalid.
    if (
      typeof value === "boolean" ||
      typeof value === "number" ||
      (typeof value === "string" &&
        /^(?:yes|no|true|false|on|off|enable|disable|[01])$/i.test(
          value.trim(),
        ))
    )
      return;
    return t(
      "Home Assistant converts this value to a boolean. Use true or false to make the intent clear.",
    );
  }
  if (registrySelectors.has(type) && typeof value !== "string")
    return t("Use text for the {0} ID.", t(type));
  if (type === "entity") {
    if (
      typeof value === "string" &&
      /^(?:[a-z0-9_]+\.[a-z0-9_]+|[a-f0-9]{32})$/i.test(value)
    )
      return;
    return t("Choose an entity ID or entity registry ID.");
  }
  if (type === "select") {
    if (settings.custom_value === true) return;
    if (!Array.isArray(settings.options) || !settings.options.length) return;
    const options = settings.options.map((item) =>
      mapping(item) ? item.value : item,
    );
    if (!options.every((option) => typeof option === "string")) return;
    if (!options.includes(String(value)))
      return t("Choose one of the options for this input.");
  }
}

export function blueprintValueIssues(
  text: string,
  installed: InstalledBlueprint[],
): Issue[] {
  const issues: Issue[] = [];
  if (!installed.length || !text.includes("use_blueprint")) return issues;
  const doc = valueDocument(text);
  const root = doc.contents;
  if (doc.errors.length || !plainMap(root)) return issues;
  const use = root.get("use_blueprint", true);
  if (!plainMap(use)) return issues;
  const path = use.get("path", true);
  if (!isScalar(path) || !literal(path)) return issues;
  const matches = installed.filter((item) => item.path === path.value);
  if (matches.length !== 1) return issues;
  return inputIssues(
    use,
    matches[0].inputs.filter((input) => !input.hidden),
  );
}

function valueDocument(text: string) {
  return parseDocument(text, {
    stringKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
  });
}

// Each offset comes from a verified use_blueprint mapping. Unrelated maps
// (including arbitrary action data) never participate in these checks.
export function localValueIssues(
  text: string,
  definitions: Map<number, BlueprintInput[]>,
): Issue[] {
  const issues: Issue[] = [];
  if (!definitions.size) return issues;
  const doc = valueDocument(text);
  if (doc.errors.length) return issues;
  visit(doc, {
    Map(_, node) {
      const inputs = node.range && definitions.get(node.range[0]);
      if (inputs && plainMap(node)) issues.push(...inputIssues(node, inputs));
    },
  });
  return issues;
}

function inputIssues(use: YAMLMap, fields: BlueprintInput[]): Issue[] {
  return mappingIssues(use.get("input", true), fields);
}

export function includedValueIssues(text: string, fields: BlueprintInput[]) {
  const doc = valueDocument(text);
  return doc.errors.length ? [] : mappingIssues(doc.contents, fields);
}

function mappingIssues(values: unknown, fields: BlueprintInput[]): Issue[] {
  const issues: Issue[] = [];
  if (!plainMap(values)) return issues;
  const inputs = new Map(fields.map((input) => [input.id, input]));
  for (const { key, value } of values.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      typeof key.value !== "string" ||
      !isNode(value) ||
      !value.range ||
      !literal(value)
    )
      continue;
    const input = inputs.get(key.value);
    if (isScalar(value) && value.value === null) {
      if (input?.required && key.range && value.range[0] === value.range[1])
        issues.push({
          start: key.range[0],
          end: key.range[1],
          code: "blueprint.empty_input",
          message: t("Choose a value for {0}.", input.name),
        });
      continue;
    }
    const selector = input?.selector;
    if (!selector || Object.keys(selector).length !== 1) continue;
    const [type, raw] = Object.entries(selector)[0];
    if (raw !== null && !mapping(raw)) continue;
    const settings = raw ?? {};
    if (
      settings.multiple !== undefined &&
      typeof settings.multiple !== "boolean"
    )
      continue;
    if (isScalar(value) && value.value === null) continue;
    const multiple =
      (type === "entity" || type === "select" || registrySelectors.has(type)) &&
      settings.multiple === true;
    function report(node: Node, message: string) {
      if (!node.range) return;
      const [start, end] = node.range;
      if (end > start)
        issues.push({ start, end, message, code: "blueprint.input." + type });
    }
    if (multiple && !isSeq(value)) {
      report(value, t("This input expects a list of values."));
      continue;
    }
    for (const item of multiple && isSeq(value) ? value.items : [value]) {
      if (!isNode(item)) continue;
      if (isScalar(item) && item.value === null) continue;
      const message = check(
        type,
        settings,
        isScalar(item) ? item.value : undefined,
      );
      if (message) report(item, message);
    }
  }
  return issues;
}
