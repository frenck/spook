import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";

import { automationSlots } from "../../automations/automation-rows.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { rowLines } from "../../yaml/selected-rows.ts";
import { yamlText } from "../../yaml/write.ts";

type Condition = Record<string, unknown>;

const entity = String.raw`(['"])([a-z0-9_]+\.[a-z0-9_]+)`;
const text = String.raw`(['"])([^'"\\]*)`;
const number = String.raw`(-?\d+(?:\.\d+)?)`;
const whole = (pattern: string) => new RegExp("^" + pattern + "$");

const isState = whole(
  String.raw`(not\s+)?is_state\(\s*${entity}\2\s*,\s*(?:${text}\4|\[([^\]]*)\])\s*\)`,
);
const isAttribute = whole(
  String.raw`(not\s+)?is_state_attr\(\s*${entity}\2\s*,\s*(['"])([a-z0-9_]+)\4\s*,\s*${text}\6\s*\)`,
);
const equals = whole(
  String.raw`states\(\s*${entity}\1\s*\)\s*([!=]=)\s*${text}\4`,
);
const compares = whole(
  String.raw`states\(\s*${entity}\1\s*\)\s*\|\s*float(?:\(\s*(?:${number}\s*)?\))?\s*([<>])\s*${number}`,
);
const listed = /^\s*(['"])([^'"\\]*)\1\s*$/;

function negated(not: unknown, condition: Condition): Condition {
  return not ? { condition: "not", conditions: [condition] } : condition;
}

function part(source: string): Condition | undefined {
  let match = isState.exec(source);
  if (match) {
    const [, not, , entity_id, , value, list] = match;
    let state: unknown = value;
    if (list !== undefined) {
      const values = list.split(",").map((item) => listed.exec(item)?.[2]);
      if (values.includes(undefined)) return;
      state = values;
    }
    return negated(not, { condition: "state", entity_id, state });
  }

  match = isAttribute.exec(source);
  if (match) {
    const [, not, , entity_id, , attribute, , state] = match;
    return negated(not, { condition: "state", entity_id, attribute, state });
  }

  match = equals.exec(source);
  if (match) {
    const [, , entity_id, operator, , state] = match;
    const condition = { condition: "state", entity_id, state };
    return negated(operator === "!=", condition);
  }

  match = compares.exec(source);
  if (match) {
    const [, , entity_id, fallback, operator, limit] = match;
    const above = operator === ">";
    // An unavailable sensor never passes a numeric condition. With this
    // default it would pass the template.
    if (
      fallback !== undefined &&
      (above ? +fallback > +limit : +fallback < +limit)
    )
      return;
    const range = above ? { above: +limit } : { below: +limit };
    return { condition: "numeric_state", entity_id, ...range };
  }
}

// The conditions that say the same as a template, when all of it can be said
// without one.
export function normalConditions(template: string): Condition[] | undefined {
  const expression = /^\s*\{\{-?((?:(?!\{\{|\}\})[\s\S])*?)-?\}\}\s*$/.exec(
    template,
  )?.[1];
  if (!expression) return;
  const result = expression
    .trim()
    .split(/\s+and\s+/)
    .map((source) => part(source.trim()));
  if (result.length && result.every((condition) => condition !== undefined))
    return result;
}

// The template condition at the cursor, written as normal conditions.
export function conditionRewrite(
  source: string,
  kind: DocumentKind | undefined,
  cursor: number,
): { start: number; end: number; text: string } | undefined {
  if (kind !== "automation" && kind !== "script") return;
  if (!source.includes("template") || !source.includes("state")) return;
  const { contents: root, errors } = parseDocument(source, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (errors.length || !isMap(root) || root.has("use_blueprint")) return;

  let found: { row: YAMLMap; start: number; end: number } | undefined;
  for (const [section, row] of automationSlots(root, kind)) {
    // A condition between the steps is a step as well.
    if (section !== "condition" && section !== "step") continue;
    if (row.get("condition") !== "template" || row.flow || row.anchor) continue;
    const lines = rowLines(source, row);
    if (lines && lines.start <= cursor && cursor <= lines.end)
      found = { row, ...lines };
  }
  if (!found) return;

  const { row, start, end } = found;
  const lines = source.slice(start, end);
  const template = row.get("value_template", true);
  if (!isScalar(template) || template.tag || template.anchor) return;
  if (typeof template.value !== "string") return;
  const known = ["condition", "value_template", "alias", "note", "enabled"];
  if (
    row.items.some(
      ({ key }) => !isScalar(key) || !known.includes(key.value as string),
    )
  )
    return;
  // Rewriting the row would lose what someone noted in it.
  if (hasComment(lines)) return;

  const conditions = normalConditions(template.value);
  if (!conditions) return;
  const settings: Condition = {};
  for (const key of ["alias", "note", "enabled"])
    if (row.has(key)) settings[key] = row.get(key);

  const [first, ...others] = conditions;
  const separate = !Object.keys(settings).length && !anyOf(root, row);
  const rows =
    others.length && !separate
      ? [{ ...settings, condition: "and", conditions }]
      : [{ ...settings, ...first }, ...others];
  const indent = " ".repeat(lines.indexOf("-"));
  const newline = lines.includes("\r\n") ? "\r\n" : "\n";
  const written = yamlText(rows, { lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line) => indent + line)
    .join(newline);
  return { start, end, text: written };
}

function hasComment(lines: string) {
  let found = false;
  const document = parseDocument(lines, { logLevel: "silent" });
  visit(document, {
    Node(_, node) {
      if (node.comment || node.commentBefore) found = true;
    },
  });
  return found || !!document.comment || !!document.commentBefore;
}

// Under "or" and "not", two conditions mean something else than both.
function anyOf(root: YAMLMap, row: YAMLMap) {
  let found = false;
  visit(root, {
    Map(_, node, path) {
      if (node !== row) return;
      const list = path.at(-1);
      const pair = path.at(-2) as { key?: unknown } | undefined;
      const parent = path.at(-3);
      const key = isScalar(pair?.key) ? pair.key.value : undefined;
      found =
        !isSeq(list) ||
        key === "or" ||
        key === "not" ||
        (isMap(parent) &&
          key === "conditions" &&
          ["or", "not"].includes(String(parent.get("condition"))));
      return visit.BREAK;
    },
  });
  return found;
}
