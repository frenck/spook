import { t } from "../../i18n.ts";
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
  return { name, detail: t(detail), definition: { start, end } };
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
    (name
      ? t("Available at runtime after {0} returns a response.", name)
      : t("Available at runtime after the action returns a response.")) +
    " " +
    t(
      "Rendering this template on its own does not run the action or supply its response.",
    );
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
  return [...(resolveScope(root, offset, kind, onRuntime)?.values() ?? [])];
}

// Diagnostics visit scalar values in source order. Each sequence keeps only
// the bindings from its completed steps. Queries inside a branch can see
// their ancestors' bindings without copying them or leaking into siblings.
// Consume the returned predicate before advancing to the next scalar.
export function variableLookup(root: YAMLMap, kind: DocumentKind) {
  const sequences = new Map<unknown, Prefix>();
  const mappings = new Map<YAMLMap, ReturnType<typeof mappingIndex>>();
  let previous = -1;
  return (offset: number) => {
    if (offset < previous) {
      sequences.clear();
      mappings.clear();
    }
    previous = offset;
    const parents: { has(name: string): boolean }[] = [];
    const scope = resolveScope(root, offset, kind, undefined, {
      sequences,
      mappings,
      parents,
    });
    if (!scope) return;
    return (name: string) =>
      scope.has(name) || parents.some((names) => names.has(name));
  };
}

// Mapping values render in order. Index each name once and move the cursor
// through the pairs as diagnostics advance. Outside a key or value all
// declarations are visible, even if the mapping follows the actions in YAML.
function mappingIndex(mapping: YAMLMap, detail: string) {
  const first = new Map<string, number>();
  for (const [index, { key }] of mapping.items.entries()) {
    const variable = declaration(key, detail);
    if (variable && !first.has(variable.name)) first.set(variable.name, index);
  }
  let cursor = 0;
  return (offset: number) => {
    if (!contains(mapping, offset)) return first;
    while (cursor < mapping.items.length) {
      const { key, value } = mapping.items[cursor];
      if (contains(key, offset) || contains(value, offset)) {
        const limit = cursor;
        return { has: (name: string) => (first.get(name) ?? Infinity) < limit };
      }
      if (
        (isNode(key) && key.range && key.range[0] > offset) ||
        (isNode(value) && value.range && value.range[0] > offset)
      )
        break;
      cursor++;
    }
    return first;
  };
}

type Prefix = {
  steps: Generator<YAMLMap>;
  next: YAMLMap | undefined;
  names: Map<string, Variable>;
};

function resolveScope(
  root: YAMLMap,
  offset: number,
  kind: DocumentKind,
  onRuntime?: (name: "wait" | "repeat" | "trigger", owner: YAMLMap) => void,
  lookup?: {
    sequences: Map<unknown, Prefix>;
    mappings: Map<YAMLMap, ReturnType<typeof mappingIndex>>;
    parents: { has(name: string): boolean }[];
  },
) {
  if (kind === "dashboard" || root.has("use_blueprint")) return;
  const names = new Map<string, Variable>();

  function builtin(name: string, detail: string, target = names) {
    target.set(name, { name, detail: t(detail) });
  }

  function bind(variables: Iterable<Variable>, target = names) {
    for (const variable of variables) target.set(variable.name, variable);
  }

  function bindMapping(mapping: unknown, detail: string) {
    if (!isMap(mapping)) return;
    if (!lookup || mapping.items.length <= 1) {
      bind(declarations(mapping, detail, offset));
      return;
    }
    let index = lookup.mappings.get(mapping);
    if (!index) {
      index = mappingIndex(mapping, detail);
      lookup.mappings.set(mapping, index);
    }
    lookup.parents.push(index(offset));
  }

  function bindTrigger(section: unknown) {
    for (const [, trigger] of triggerSlots(section)) {
      const local = trigger.get("variables", true);
      if (contains(local, offset)) {
        builtin("trigger", "Automation trigger");
        onRuntime?.("trigger", trigger);
        bindMapping(local, "Trigger variable");
      }
    }
  }

  function sequence(section: unknown) {
    let prefix = lookup?.sequences.get(section);
    if (!prefix) {
      const steps = rows(section);
      prefix = {
        steps,
        next: steps.next().value,
        names: lookup ? new Map<string, Variable>() : names,
      };
      lookup?.sequences.set(section, prefix);
    }
    lookup?.parents.push(prefix.names);
    while (prefix.next) {
      const step = prefix.next;
      if (contains(step, offset)) {
        insideStep(step);
        break;
      }
      if (step.range && step.range[1] > offset) break;
      prefix.next = prefix.steps.next().value;
      if (!step.range || step.get("enabled") === false) continue;
      bind(outputs(step), prefix.names);
      if (step.has("wait_for_trigger") || step.has("wait_template")) {
        builtin("wait", "Wait result", prefix.names);
        onRuntime?.("wait", step);
      }
    }
  }

  // Descend only into the branch containing the cursor. A sibling may
  // never execute or may run concurrently.
  function insideStep(step: YAMLMap) {
    const variables = step.get("variables", true);
    if (contains(variables, offset))
      bindMapping(variables, "Sequence variable");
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
    bindMapping(triggerVariables, "Trigger variable");
    if (contains(triggerVariables, offset) || contains(triggers, offset)) {
      bindTrigger(triggers);
      return names;
    }
    builtin("trigger", "Automation trigger");
  } else bindMapping(root.get("fields", true), "Script field");

  bindMapping(variables, "Variable");
  if (contains(actions, offset)) {
    builtin("context", "Run context");
    sequence(actions);
  } else if (
    !contains(variables, offset) &&
    !(automation && contains(conditions, offset))
  )
    return;
  return names;
}
