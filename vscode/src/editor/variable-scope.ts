import { isMap, isNode, isScalar, parseDocument, type YAMLMap } from "yaml";
import { rows } from "./action-position.ts";
import type { DocumentKind } from "./draft.ts";

type Variable = {
  name: string;
  detail: string;
  definition?: { start: number; end: number };
};

function contains(node: unknown, offset: number) {
  return (
    isNode(node) &&
    node.range &&
    node.range[0] <= offset &&
    offset <= node.range[1]
  );
}

export function variablesAt(
  text: string,
  offset: number,
  kind: DocumentKind,
): Variable[] {
  if (kind === "dashboard") return [];
  const root = parseDocument(text, { stringKeys: true }).contents;
  if (!isMap(root) || root.has("use_blueprint")) return [];
  const names = new Map<string, Variable>();

  function builtin(name: string, detail: string) {
    names.set(name, { name, detail });
  }

  function declare(node: unknown, detail: string) {
    if (!isScalar(node) || !node.range || typeof node.value !== "string")
      return;
    const name = node.value;
    if (!/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(name)) return;
    const [start, end] = node.range;
    names.set(name, { name, detail, definition: { start, end } });
  }

  // A variables mapping renders one entry at a time. Its current value
  // can still reference an earlier binding of the same name.
  function declarations(mapping: unknown, detail: string) {
    if (!isMap(mapping)) return;
    for (const { key, value } of mapping.items) {
      if (contains(key, offset) || contains(value, offset)) break;
      declare(key, detail);
    }
  }

  function sequence(section: unknown, parallel = false) {
    for (const step of rows(section)) {
      if (contains(step, offset)) {
        insideStep(step);
        break;
      }
      if (
        parallel ||
        !step.range ||
        step.range[1] > offset ||
        step.get("enabled") === false
      )
        continue;
      declarations(step.get("variables", true), "Sequence variable");
      if (step.has("action") || step.has("service"))
        declare(step.get("response_variable", true), "Action response");
      if (step.has("wait_for_trigger") || step.has("wait_template"))
        builtin("wait", "Wait result");
    }
  }

  // Descend only into the branch containing the cursor. A sibling may
  // never execute or may run concurrently.
  function insideStep(step: YAMLMap) {
    const variables = step.get("variables", true);
    if (contains(variables, offset))
      declarations(variables, "Sequence variable");
    const repeat = step.get("repeat", true);
    if (isMap(repeat) && contains(repeat, offset)) {
      for (const key of ["sequence", "while", "until"]) {
        const part = repeat.get(key, true);
        if (!contains(part, offset)) continue;
        builtin("repeat", "Current iteration");
        if (key === "sequence") sequence(part);
      }
    }
    for (const key of ["then", "else", "default", "sequence", "parallel"]) {
      const part = step.get(key, true);
      if (contains(part, offset)) sequence(part, key === "parallel");
    }
    for (const branch of rows(step.get("choose", true))) {
      const part = branch.get("sequence", true);
      if (contains(part, offset)) sequence(part);
    }
  }

  const automation = kind === "automation";
  const actions = automation
    ? (root.get("actions", true) ?? root.get("action", true))
    : root.get("sequence", true);
  const conditions =
    root.get("conditions", true) ?? root.get("condition", true);
  const triggers = root.get("triggers", true) ?? root.get("trigger", true);
  const triggerVariables = root.get("trigger_variables", true);
  const variables = root.get("variables", true);
  builtin("this", automation ? "Current automation" : "Current script");
  if (automation) {
    declarations(triggerVariables, "Trigger variable");
    if (contains(triggerVariables, offset) || contains(triggers, offset)) {
      for (const trigger of rows(triggers)) {
        const local = trigger.get("variables", true);
        if (contains(local, offset)) {
          builtin("trigger", "Automation trigger");
          declarations(local, "Trigger variable");
        }
      }
      return [...names.values()];
    }
    builtin("trigger", "Automation trigger");
  } else declarations(root.get("fields", true), "Script field");

  declarations(variables, "Variable");
  if (contains(actions, offset)) {
    builtin("context", "Run context");
    sequence(actions);
  } else if (
    !contains(variables, offset) &&
    !(automation && contains(conditions, offset))
  )
    return [];
  return [...names.values()];
}
