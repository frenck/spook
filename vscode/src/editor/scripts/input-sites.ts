import { isMap, isScalar, type YAMLMap } from "yaml";

import { actionSteps } from "../automations/automation-rows.ts";
import { flowRoot, writtenTwice } from "../automations/flow-root.ts";
import { literalMaps } from "../configuration/literal-maps.ts";
import {
  sectionYaml,
  type ValidationSection,
} from "../configuration/sections.ts";
import { placeholders } from "../configuration/tags.ts";
import { parseYaml, type YamlDocument } from "../yaml/parse.ts";
import { shifted } from "../yaml/spans.ts";
import { textRange } from "../yaml/text-range.ts";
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
    scriptCalls(section.text, section.kind, section.start, () =>
      sectionYaml(section),
    ),
    ({ site }) => site,
  );
  return calls.sort((a, b) => a.start - b.start);
}

// The input of a script call at this place, and the call it is in.
export function scriptFieldAt(section: ValidationSection, offset: number) {
  for (const call of scriptCallSites(section)) {
    const field = call.fields.find(
      ({ start, end }) => start <= offset && offset <= end,
    );
    if (field) return { call, name: field.id };
  }
}

// Use the same literal call and input guards for navigation and completion.
export function* scriptCalls(
  text: string,
  kind?: ValidationSection["kind"],
  base = 0,
  // The tree of the text, when there is one already.
  tree: () => YamlDocument = () =>
    parseYaml(text, { customTags: placeholders }),
): Generator<{ site: Call; inputs?: YAMLMap }> {
  if (!text.includes("script.") || kind === "dashboard") return;
  const doc = tree();
  const root = flowRoot(doc, kind);
  if (
    !root ||
    doc.warnings.length ||
    root.has("blueprint") ||
    writtenTwice(root, "action")
  )
    return;

  const safe = literalMaps(root);

  function literal(node: unknown): Field | undefined {
    if (
      !isScalar(node) ||
      node.tag ||
      node.anchor ||
      typeof node.value !== "string"
    )
      return;
    const range = textRange(text, node);
    return range && { id: node.value, ...shifted(range, base) };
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
