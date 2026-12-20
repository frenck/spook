import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  type YAMLMap,
} from "yaml";
import { actionName, rows } from "../completion/action-position.ts";
import {
  automationSlots,
  triggerSlots,
} from "../automations/automation-rows.ts";
import type { DocumentKind } from "../drafts/draft.ts";

export type Variable = {
  name: string;
  detail: string;
  description?: string;
  definition?: { start: number; end: number };
};

type Declaration = Variable & {
  definition: NonNullable<Variable["definition"]>;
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
  return isMap(root) ? variablesIn(root, offset, kind) : [];
}

function declaration(node: unknown, detail: string): Declaration | undefined {
  if (!isScalar(node) || !node.range || typeof node.value !== "string") return;
  const name = node.value;
  if (!/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(name)) return;
  const [start, end] = node.range;
  return { name, detail, definition: { start, end } };
}

function* declarations(mapping: unknown, detail: string, offset?: number) {
  if (!isMap(mapping)) return;
  for (const { key, value } of mapping.items) {
    // Mappings render in order. The current value can refer to an earlier
    // declaration of the same name.
    if (
      offset !== undefined &&
      (contains(key, offset) || contains(value, offset))
    )
      break;
    const variable = declaration(key, detail);
    if (variable) yield variable;
  }
}

export function actionResponse(step: YAMLMap) {
  const action = step.get("action", true) ?? step.get("service", true);
  const output = step.get("response_variable", true);
  if (!action || !isScalar(output) || output.tag) return;
  const response = declaration(output, "Action response");
  if (!response) return;
  const name = isScalar(action) && !action.tag && actionName(step);
  response.description =
    `Available at runtime after ${name || "the action"} returns a response. ` +
    "Rendering this template on its own does not run the action or supply its response.";
  return response;
}

function* outputs(step: YAMLMap) {
  yield* declarations(step.get("variables", true), "Sequence variable");
  const response = actionResponse(step);
  if (response) yield response;
}

export function variableDeclarations(
  root: YAMLMap,
  kind: DocumentKind,
): Declaration[] {
  if (kind === "dashboard" || root.has("use_blueprint")) return [];
  const result =
    kind === "automation"
      ? [
          ...declarations(
            root.get("trigger_variables", true),
            "Trigger variable",
          ),
        ]
      : [...declarations(root.get("fields", true), "Script field")];
  result.push(...declarations(root.get("variables", true), "Variable"));
  for (const [section, row] of automationSlots(root, kind)) {
    if (section === "step") result.push(...outputs(row));
    if (section === "trigger")
      result.push(
        ...declarations(row.get("variables", true), "Trigger variable"),
      );
  }
  return result.sort((a, b) => a.definition.start - b.definition.start);
}

export function variablesIn(
  root: YAMLMap,
  offset: number,
  kind: DocumentKind,
  onRuntime?: (name: "wait" | "repeat" | "trigger", owner: YAMLMap) => void,
): Variable[] {
  if (kind === "dashboard" || root.has("use_blueprint")) return [];
  const names = new Map<string, Variable>();

  function builtin(name: string, detail: string) {
    names.set(name, { name, detail });
  }

  function bind(variables: Iterable<Variable>) {
    for (const variable of variables) names.set(variable.name, variable);
  }

  function bindTrigger(section: unknown) {
    for (const [, trigger] of triggerSlots(section)) {
      const local = trigger.get("variables", true);
      if (contains(local, offset)) {
        builtin("trigger", "Automation trigger");
        onRuntime?.("trigger", trigger);
        bind(declarations(local, "Trigger variable", offset));
      }
    }
  }

  function sequence(section: unknown) {
    for (const step of rows(section)) {
      if (contains(step, offset)) {
        insideStep(step);
        break;
      }
      if (
        !step.range ||
        step.range[1] > offset ||
        step.get("enabled") === false
      )
        continue;
      bind(outputs(step));
      if (step.has("wait_for_trigger") || step.has("wait_template")) {
        builtin("wait", "Wait result");
        onRuntime?.("wait", step);
      }
    }
  }

  // Descend only into the branch containing the cursor. A sibling may
  // never execute or may run concurrently.
  function insideStep(step: YAMLMap) {
    const variables = step.get("variables", true);
    if (contains(variables, offset))
      bind(declarations(variables, "Sequence variable", offset));
    bindTrigger(step.get("wait_for_trigger", true));
    const repeat = step.get("repeat", true);
    if (isMap(repeat) && contains(repeat, offset)) {
      for (const key of ["sequence", "while", "until"]) {
        const part = repeat.get(key, true);
        if (!contains(part, offset)) continue;
        builtin("repeat", "Current iteration");
        onRuntime?.("repeat", repeat);
        if (key === "sequence") sequence(part);
      }
    }
    for (const key of ["then", "else", "default", "sequence"]) {
      const part = step.get(key, true);
      if (contains(part, offset)) sequence(part);
    }
    // A parallel branch can itself be a bare list of sequential actions.
    const parallel = step.get("parallel", true);
    for (const branch of isSeq(parallel) ? parallel.items : [parallel]) {
      if (contains(branch, offset)) {
        sequence(branch);
        break;
      }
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
    bind(declarations(triggerVariables, "Trigger variable", offset));
    if (contains(triggerVariables, offset) || contains(triggers, offset)) {
      bindTrigger(triggers);
      return [...names.values()];
    }
    builtin("trigger", "Automation trigger");
  } else bind(declarations(root.get("fields", true), "Script field", offset));

  bind(declarations(variables, "Variable", offset));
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
