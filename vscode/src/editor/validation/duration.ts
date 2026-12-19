import { isMap, isScalar, parseDocument, visit, type YAMLMap } from "yaml";
import { automationSlots } from "../automations/automation-rows.ts";
import { placeholders } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { typo } from "./input-schema.ts";

export const classicDurationUnits = [
  "days",
  "hours",
  "minutes",
  "seconds",
  "milliseconds",
];

export function classicFor(scope: "trigger" | "condition", owner: string) {
  return (
    owner === "state" ||
    (scope === "trigger" && (owner === "numeric_state" || owner === "template"))
  );
}

type Problem = {
  start: number;
  end: number;
  message: string;
  replacement?: string;
};

function duration(scope: string, row: YAMLMap) {
  if (scope === "step") {
    const delay = row.has("delay");
    if (!delay && row.has("wait_for_trigger") === row.has("wait_template"))
      return;
    const allowed = delay
      ? ["delay"]
      : ["wait_template", "wait_for_trigger", "timeout", "continue_on_timeout"];
    allowed.push("alias", "note", "enabled", "continue_on_error");
    if (
      row.items.every(
        ({ key }) => isScalar(key) && allowed.includes(String(key.value)),
      )
    )
      return row.get(delay ? "delay" : "timeout", true);
  } else if (scope === "trigger" || scope === "condition") {
    if (
      row.has("action") ||
      row.has("service") ||
      (row.has("platform") && row.has("trigger"))
    )
      return;
    const name = row.get(
      scope === "trigger" && row.has("platform") ? "platform" : scope,
      true,
    );
    if (
      isScalar(name) &&
      !name.tag &&
      !name.anchor &&
      typeof name.value === "string" &&
      classicFor(scope, name.value)
    )
      return row.get("for", true);
  }
}

const abbreviations = new Map([
  ["hr", "hours"],
  ["hrs", "hours"],
  ["min", "minutes"],
  ["mins", "minutes"],
  ["sec", "seconds"],
  ["secs", "seconds"],
  ["ms", "milliseconds"],
]);

function problems(text: string, map: YAMLMap): Problem[] {
  const result: Problem[] = [];
  const proposed = new Map<string, Problem>();
  for (const { key, value } of map.items) {
    if (
      !isScalar(key) ||
      !key.range ||
      typeof key.value !== "string" ||
      !isScalar(value) ||
      value.anchor ||
      value.tag ||
      value.value === null ||
      /\{[{%#]|\[\[/.test(String(value.value))
    )
      return [];
    const unit = key.value;
    if (classicDurationUnits.includes(unit)) continue;
    const quote =
      key.type === "QUOTE_SINGLE" || key.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = key.range[0] + quote;
    const end = key.range[1] - quote;
    if (
      !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(unit) ||
      text.slice(start, end) !== unit
    )
      continue;
    const problem: Problem = {
      start,
      end,
      message:
        "Unknown duration unit. Use days, hours, minutes, seconds or milliseconds.",
    };
    const lower = unit.toLowerCase();
    const matches = classicDurationUnits.filter((candidate) =>
      typo(lower, candidate),
    );
    const next =
      abbreviations.get(lower) ??
      (matches.length === 1 ? matches[0] : undefined);
    if (next && !map.has(next)) {
      const previous = proposed.get(next);
      if (previous) delete previous.replacement;
      else {
        proposed.set(next, problem);
        problem.replacement = next;
      }
    }
    result.push(problem);
  }
  return result;
}

export function durationProblems(text: string, kind: DocumentKind): Problem[] {
  if (kind === "dashboard" || !/\b(?:for|delay|timeout)\b/.test(text))
    return [];
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    customTags: placeholders,
    logLevel: "error",
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint") ||
    root.has("blueprint") ||
    root.has("sequence") !== (kind === "script") ||
    ["trigger", "condition", "action"].some(
      (key) => root.has(key) && root.has(key + "s"),
    )
  )
    return [];

  // Merges, templated keys and shared collections can change the owning row.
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
  const result: Problem[] = [];
  for (const [scope, row] of automationSlots(root, kind)) {
    if (!safe.has(row)) continue;
    const map = duration(scope, row);
    if (isMap(map) && safe.has(map)) result.push(...problems(text, map));
  }
  return result.sort((a, b) => a.start - b.start);
}
