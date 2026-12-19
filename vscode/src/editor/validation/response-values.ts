import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { actionName, actionSteps } from "../completion/action-position.ts";
import { placeholders } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";

type Problem = {
  code: "response.type" | "response.empty" | "response.stop_error";
  start: number;
  end: number;
  message: string;
};

const common = [
  "alias",
  "note",
  "enabled",
  "continue_on_error",
  "response_variable",
];
const stopKeys = new Set([...common, "stop", "error"]);
const actionKeys = new Set([
  ...common,
  "action",
  "service",
  "entity_id",
  "data",
  "data_template",
  "target",
  "metadata",
]);

// Only diagnose numbers that both Home Assistant YAML and managed drafts
// read as numbers. For example, 1e3 can be a string in YAML 1.1.
function plainNumber(source: string | undefined) {
  return !!source && /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(source);
}

function errorStop(value: unknown) {
  if (!isScalar(value) || value.tag || value.anchor) return false;
  const flag = value.value;
  if (typeof flag === "number") return plainNumber(value.source) && flag !== 0;
  if (typeof flag === "string")
    return /^(?:1|true|yes|on|enable)$/i.test(flag.trim());
  return flag === true;
}

function check(step: YAMLMap): Problem | undefined {
  const stop = step.has("stop");
  const owner = step.get(
    stop ? "stop" : step.has("action") ? "action" : "service",
    true,
  );
  const keys = stop ? stopKeys : actionKeys;
  if (
    !isScalar(owner) ||
    owner.tag ||
    owner.anchor ||
    (!stop &&
      (!actionName(step) || (step.has("action") && step.has("service")))) ||
    !step.items.every(({ key }) => isScalar(key) && keys.has(String(key.value)))
  )
    return;
  const pair = step.items.find(
    ({ key }) => isScalar(key) && key.value === "response_variable",
  );
  if (!pair || !isScalar(pair.key) || !pair.key.range) return;
  const keyRange = pair.key.range;
  const { value } = pair;
  if (
    !isNode(value) ||
    isAlias(value) ||
    value.tag ||
    value.anchor ||
    !value.range
  )
    return;

  if (stop && errorStop(step.get("error", true)))
    return {
      code: "response.stop_error",
      start: keyRange[0],
      end: keyRange[1],
      message:
        "A stop with error enabled cannot return a response. Remove response_variable or disable error.",
    };

  const [start, end] =
    value.range[0] === value.range[1] ? keyRange : value.range;
  if (isScalar(value)) {
    if (typeof value.value === "number" && !plainNumber(value.source)) return;
    if (typeof value.value === "string") {
      if (value.value.trim()) return;
      return {
        code: "response.empty",
        start,
        end,
        message: stop
          ? "Name the variable to return to the caller."
          : "Name the variable that will store the action response.",
      };
    }
  }
  return {
    code: "response.type",
    start,
    end,
    message: "response_variable must be a string naming a variable.",
  };
}

export function responseProblems(text: string, kind: DocumentKind): Problem[] {
  if (kind === "dashboard" || !text.includes("response_variable")) return [];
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
    root.has("blueprint") ||
    root.has("use_blueprint") ||
    root.has("sequence") !== (kind === "script") ||
    (root.has("action") && root.has("actions"))
  )
    return [];

  // A merge, shared collection or computed key can change the owning step.
  const safe = new Set<YAMLMap>();
  visit(doc, {
    Collection(_, node) {
      if (node.tag || node.anchor) return visit.SKIP;
      if (!isMap(node)) return;
      for (const { key } of node.items)
        if (
          !isScalar(key) ||
          key.tag ||
          key.anchor ||
          typeof key.value !== "string" ||
          key.value === "<<" ||
          /\{[{%#]|\[\[/.test(key.value)
        )
          return visit.SKIP;
      safe.add(node);
    },
  });
  const result: Problem[] = [];
  for (const step of actionSteps(root)) {
    if (!safe.has(step) || !step.has("response_variable")) continue;
    const issue = check(step);
    if (issue) result.push(issue);
    if (result.length === 100) break;
  }
  return result.sort((a, b) => a.start - b.start);
}
