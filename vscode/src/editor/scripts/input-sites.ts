import { isMap, isScalar, parseDocument, visit, type YAMLMap } from "yaml";
import { actionSteps } from "../completion/action-position.ts";
import type { ValidationSection } from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { directScript } from "./identities.ts";
import { scriptTarget } from "./target.ts";

type Field = { id: string; start: number; end: number };
type Call = {
  action: string;
  entity?: string;
  start: number;
  end: number;
  fields: Field[];
};

export function scriptCallSites(section: ValidationSection): Call[] {
  const calls = Array.from(
    scriptCalls(section.text, section.kind, section.start),
    ({ site }) => site,
  );
  return calls.sort((a, b) => a.start - b.start);
}

// Use the same literal call and input guards for navigation and completion.
export function* scriptCalls(
  text: string,
  kind?: ValidationSection["kind"],
  base = 0,
): Generator<{ site: Call; inputs?: YAMLMap }> {
  if (!text.includes("script.") || kind === "dashboard") return;
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: placeholders,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    (kind && root.has("sequence") !== (kind === "script")) ||
    root.has("use_blueprint") ||
    root.has("blueprint") ||
    (root.has("action") && root.has("actions"))
  )
    return;

  // A dynamic key or merge can introduce another action, target or field.
  // Ignore descendants of such mappings but retain independent sibling calls.
  const safe = new Set<YAMLMap>();
  visit(doc, {
    Collection(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
      if (!isMap(node)) return;
      for (const { key } of node.items) {
        if (
          !isScalar(key) ||
          key.tag ||
          key.anchor ||
          typeof key.value !== "string" ||
          key.value === "<<" ||
          /\{[{%#]|\[\[/.test(key.value)
        )
          return visit.SKIP;
      }
      safe.add(node);
    },
  });

  function literal(node: unknown): Field | undefined {
    if (
      !isScalar(node) ||
      node.tag ||
      node.anchor ||
      !node.range ||
      typeof node.value !== "string"
    )
      return;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = node.range[0] + quote;
    const end = node.range[1] - quote;
    if (text.slice(start, end) !== node.value) return;
    return { id: node.value, start: base + start, end: base + end };
  }

  function inputs(node: unknown): Field[] | undefined {
    if (
      node === undefined ||
      (isScalar(node) &&
        !node.tag &&
        node.range &&
        node.range[0] === node.range[1])
    )
      return [];
    if (!isMap(node) || !safe.has(node)) return;
    const fields: Field[] = [];
    for (const { key } of node.items) {
      const field = literal(key);
      if (!field || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/.test(field.id)) return;
      fields.push(field);
    }
    return fields;
  }

  for (const step of actionSteps(root)) {
    if (
      !safe.has(step) ||
      step.has("action") === step.has("service") ||
      step.has("service_template") ||
      step.has("data_template") ||
      step.has("service_data")
    )
      continue;
    const site = literal(
      step.get(step.has("action") ? "action" : "service", true),
    );
    if (!site) continue;
    const { id: action, start, end } = site;
    const data = step.get("data", true);
    let args = data;
    let entity: string | undefined;
    if (action === "script.turn_on") {
      entity = scriptTarget(step);
      const target = step.get("target", true);
      if (
        !entity ||
        (isMap(target) && !safe.has(target)) ||
        (isMap(data) && !safe.has(data))
      )
        continue;
      args = isMap(data) ? data.get("variables", true) : undefined;
    } else if (!directScript(action)) continue;
    const fields = inputs(args);
    if (fields)
      yield {
        site: { action, ...(entity && { entity }), start, end, fields },
        inputs: isMap(args) ? args : undefined,
      };
  }
}
