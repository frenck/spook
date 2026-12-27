import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  type Scalar,
  visit,
  type YAMLMap,
} from "yaml";

import { actionName, actionSteps } from "../automations/automation-rows.ts";
import { markdownTemplates } from "../dashboards/markdown-templates.ts";
import { parseYaml } from "../yaml/parse.ts";
import type { Span } from "../yaml/spans.ts";

const maxTemplateLength = 8192;

type Template = Span & { node: Scalar<string> };

const containers = new Set([
  "choose",
  "default",
  "sequence",
  "parallel",
  "repeat",
  "then",
  "else",
  "if",
  "while",
  "until",
  "conditions",
  "condition",
  "wait_for_trigger",
]);

function templateField(path: string[]) {
  const section = path[0];
  if (section === "variables" || section === "trigger_variables")
    return path.length === 2;
  if (
    ![
      "action",
      "actions",
      "sequence",
      "condition",
      "conditions",
      "trigger",
      "triggers",
    ].includes(section)
  )
    return false;
  const field = path.at(-1);
  const fields = path.slice(1, -1);
  if (
    ["data", "data_template", "target", "variables"].includes(
      fields.at(-1) ?? "",
    )
  )
    fields.pop();
  else if (field !== "value_template" && field !== "wait_template")
    return false;
  return fields.every((key) => containers.has(key));
}

// Only a real script launch owns this extra layer of input names. Do not
// interpret arbitrary service payloads or prose as script expressions.
function launchExpressions(root: YAMLMap) {
  const values = new Set<unknown>();
  for (const step of actionSteps(root)) {
    if (
      actionName(step) !== "script.turn_on" ||
      step.has("action") === step.has("service") ||
      step.has("service_template") ||
      step.has("data_template") ||
      step.has("<<")
    )
      continue;
    const data = step.get("data", true);
    if (!isMap(data) || data.has("<<")) continue;
    const inputs = data.get("variables", true);
    if (!isMap(inputs) || inputs.has("<<")) continue;
    for (const { key, value } of inputs.items) {
      if (
        !isScalar(key) ||
        typeof key.value !== "string" ||
        !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key.value) ||
        !isScalar(value) ||
        typeof value.value !== "string"
      )
        continue;
      if (wholeExpression(value.value)) values.add(value);
    }
  }
  return values;
}

// Only replace a block's one content line. Keep its header, indentation,
// chomping and final newline, leaving ambiguous multiline folds alone.
function encode(raw: string, value: string) {
  if (raw.startsWith('"')) return JSON.stringify(value);
  if (raw.startsWith("'") && !/[\r\n]/.test(value))
    return "'" + value.replaceAll("'", "''") + "'";
  const block = /^([>|][^\n]*\n +)[^ \r\n][^\r\n]*((?:\r?\n)*)$/.exec(raw);
  if (block && !/[\r\n]/.test(value.trimEnd()))
    return block[1] + value.replace(/\n+$/, "") + block[2];
  return;
}

function wholeExpression(value: string) {
  const expression = value.trim();
  return (
    expression.startsWith("{{") &&
    expression.endsWith("}}") &&
    !/\{[{%#]/.test(expression.slice(2)) &&
    expression.indexOf("}}") === expression.length - 2
  );
}

function read(text: string, selection?: Span, dashboard = false) {
  const doc = parseYaml(text);
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(doc.contents) ||
    doc.contents.has("views") !== dashboard ||
    doc.contents.has("strategy") ||
    doc.contents.has("use_blueprint")
  )
    return;
  const templates: Template[] = [];
  const markdown = dashboard && markdownTemplates(doc.contents);
  const launches =
    !dashboard &&
    text.includes("script.turn_on") &&
    launchExpressions(doc.contents);
  let safe = true;
  visit(doc, {
    Node(key, node, parents) {
      if (isAlias(node) || node.anchor || node.tag) {
        safe = false;
        return visit.BREAK;
      }
      if (
        key !== "value" ||
        !isScalar(node) ||
        typeof node.value !== "string" ||
        !node.range ||
        !/\{[{%]/.test(node.value)
      )
        return;
      const [start, end] = node.range;
      if (
        end - start > maxTemplateLength ||
        node.value.length > maxTemplateLength
      )
        return;
      if (selection && (start < selection.start || end > selection.end)) return;
      const path = parents
        .filter(isPair)
        .map((pair) => (isScalar(pair.key) ? String(pair.key.value) : ""));
      if (
        (markdown
          ? markdown.has(node) && wholeExpression(node.value)
          : templateField(path) || (launches && launches.has(node))) &&
        encode(text.slice(start, end), node.value) !== undefined
      )
        templates.push({ start, end, node: node as Scalar<string> });
    },
  });
  if (safe) return { doc, templates };
}

export async function formatTemplates(
  text: string,
  format: (value: string) => Promise<string | undefined>,
  selection?: Span,
  dashboard = false,
): Promise<string> {
  if (!/\{[{%]/.test(text)) return text;
  const source = read(text, selection, dashboard);
  if (!source?.templates.length) return text;

  const values = new Map<string, Promise<string | undefined>>();
  for (const { node } of source.templates) {
    if (values.size >= 12) break;
    if (!values.has(node.value))
      values.set(
        node.value,
        format(node.value).catch(() => undefined),
      );
  }
  let output = "";
  let offset = 0;
  for (const { start, end, node } of source.templates) {
    const value = await values.get(node.value);
    if (!value || value === node.value) continue;
    const replacement = encode(text.slice(start, end), value);
    if (replacement === undefined) continue;
    output += text.slice(offset, start) + replacement;
    offset = end;
    node.value = value;
  }
  if (!offset) return text;
  output += text.slice(offset);
  // Only scalar spans changed. Verify the resulting YAML against the exact
  // decoded values approved by the connected formatter.
  const result = read(output, undefined, dashboard);
  return result &&
    JSON.stringify(result.doc.toJS()) === JSON.stringify(source.doc.toJS())
    ? output
    : text;
}
