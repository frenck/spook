import { isMap, isNode, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { actionName, automationSlots } from "../automations/automation-rows.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { parseYaml } from "../yaml/parse.ts";

export type Variable = {
  name: string;
  detail: string;
  description?: string;
  definition?: { start: number; end: number };
  // What a name that Home Assistant fills in is about: the step that waits, the
  // repeat around it, or the trigger that declares variables of its own.
  owner?: YAMLMap;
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
  const root = parseYaml(text).contents;
  return isMap(root) ? variablesIn(root, offset, kind) : [];
}

function declaration(node: unknown, detail: string): Declaration | undefined {
  if (!isScalar(node) || !node.range || typeof node.value !== "string") return;
  const name = node.value;
  if (!/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(name)) return;
  const [start, end] = node.range;
  return { name, detail: t(detail), definition: { start, end } };
}

function* declarations(mapping: unknown, detail: string) {
  if (!isMap(mapping)) return;
  for (const { key } of mapping.items) {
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
): Variable[] {
  return variableScopes(root, kind)(offset)?.all() ?? [];
}

// The names that come from one place, like a mapping or the steps before.
type Names = {
  get(name: string): Variable | undefined;
  values(): Iterable<Variable>;
};

class Scope {
  // From the outside in. The innermost one wins.
  private readonly levels: Names[];

  constructor(levels: Names[]) {
    this.levels = levels;
  }

  get(name: string) {
    for (let index = this.levels.length - 1; index >= 0; index--) {
      const variable = this.levels[index].get(name);
      if (variable) return variable;
    }
  }

  all() {
    const names = new Map<string, Variable>();
    for (const level of this.levels)
      for (const variable of level.values()) names.set(variable.name, variable);
    return [...names.values()];
  }
}

// What templates can use, for each of them in turn. Going through a document
// from top to bottom continues where the last one was, so a long sequence is
// walked once. Going back starts over. Use a scope before asking for the next
// one: they share the names of the steps before.
export function variableScopes(root: YAMLMap, kind: DocumentKind) {
  if (kind === "dashboard" || root.has("use_blueprint")) return () => undefined;

  const automation = kind === "automation";
  const actions = automation
    ? (root.get("actions", true) ?? root.get("action", true))
    : root.get("sequence", true);
  const conditions =
    root.get("conditions", true) ?? root.get("condition", true);
  const triggers = root.get("triggers", true) ?? root.get("trigger", true);
  const triggerVariables = root.get("trigger_variables", true);
  const variables = root.get("variables", true);

  const current = builtin(
    "this",
    automation ? "Current automation" : "Current script",
  );
  const trigger = builtin("trigger", "Automation trigger");
  const context = builtin("context", "Run context");

  let walk = new ScopeWalk(0);
  return (offset: number) => {
    if (offset < walk.offset) walk = new ScopeWalk(offset);
    if (walk.continueTo(offset)) return walk.scope;

    walk.addOne(current);
    if (automation) {
      walk.addMapping(triggerVariables, "Trigger variable");
      if (contains(triggerVariables, offset) || contains(triggers, offset)) {
        walk.enterTrigger(triggers);
        return walk.scope;
      }
      walk.addOne(trigger);
    } else walk.addMapping(root.get("fields", true), "Script field");

    walk.addMapping(variables, "Variable");
    if (contains(actions, offset)) {
      walk.addOne(context);
      walk.enterSequence(actions);
    } else if (
      !contains(variables, offset) &&
      !(automation && contains(conditions, offset))
    )
      return;
    return walk.scope;
  };
}

function builtin(name: string, detail: string, owner?: YAMLMap): Variable {
  return { name, detail: t(detail), ...(owner && { owner }) };
}

function isBefore(node: unknown, offset: number) {
  return !isNode(node) || !node.range || node.range[1] < offset;
}

const itemsOf = (section: unknown) =>
  isSeq(section) ? section.items : [section];

// Remembers how far it is in every list and mapping it passed. That is what
// makes the next offset cheap.
class ScopeWalk {
  offset: number;
  private readonly levels: Names[] = [];
  // The steps around the offset, from the outside in, each with how many levels
  // there are around it.
  private readonly around: { step: YAMLMap; levels: number }[] = [];
  private readonly reached = new Map<unknown, number>();
  private readonly mappings = new Map<YAMLMap, Declarations>();
  private readonly sequences = new Map<unknown, FinishedSteps>();

  constructor(offset: number) {
    this.offset = offset;
  }

  get scope() {
    return new Scope(this.levels);
  }

  // False when the offset is outside all steps of the one before. Then it has to
  // be found from the top. Within a step, everything around that step is the
  // same, so a deep one does not go through all steps around it again.
  continueTo(offset: number) {
    this.offset = offset;
    let last = this.around.pop();
    while (last && !contains(last.step, offset)) last = this.around.pop();

    this.levels.length = last?.levels ?? 0;
    if (last) this.enterStep(last.step);
    return !!last;
  }

  addOne(variable: Variable) {
    this.add(new Map([[variable.name, variable]]));
  }

  private add(names: Names) {
    this.levels.push(names);
  }

  addMapping(mapping: unknown, detail: string) {
    if (!isMap(mapping)) return;

    let declared = this.mappings.get(mapping);
    if (!declared) {
      declared = new Declarations(mapping, detail);
      this.mappings.set(mapping, declared);
    }
    this.add(declared.at(this.offset));
  }

  enterTrigger(section: unknown) {
    const row = this.itemIn(section);
    if (!isMap(row)) return;

    const local = row.get("variables", true);
    if (contains(local, this.offset)) {
      this.addOne(builtin("trigger", "Automation trigger", row));
      this.addMapping(local, "Trigger variable");
    }
    if (row.items.length === 1) this.enterTrigger(row.get("triggers", true));
  }

  enterSequence(section: unknown) {
    let steps = this.sequences.get(section);
    if (!steps) {
      steps = new FinishedSteps(section);
      this.sequences.set(section, steps);
    }
    const step = steps.finishBefore(this.offset);
    this.add(steps.names);
    if (isMap(step) && contains(step, this.offset)) this.enterStep(step);
  }

  // Descend only into the branch containing the cursor. A sibling may
  // never execute or may run concurrently.
  private enterStep(step: YAMLMap) {
    const { offset } = this;
    this.around.push({ step, levels: this.levels.length });

    const variables = step.get("variables", true);
    if (contains(variables, offset))
      this.addMapping(variables, "Sequence variable");
    this.enterTrigger(step.get("wait_for_trigger", true));

    const repeat = step.get("repeat", true);
    if (isMap(repeat) && contains(repeat, offset)) {
      for (const key of ["sequence", "while", "until"]) {
        const part = repeat.get(key, true);
        if (!contains(part, offset)) continue;
        this.addOne(builtin("repeat", "Current iteration", repeat));
        if (key === "sequence") this.enterSequence(part);
      }
    }

    // A parallel branch can itself be a bare list of sequential actions.
    const choice = this.itemIn(step.get("choose", true));
    for (const part of [
      ...["then", "else", "default", "sequence"].map((k) => step.get(k, true)),
      this.itemIn(step.get("parallel", true)),
      isMap(choice) && choice.get("sequence", true),
    ])
      if (contains(part, offset)) this.enterSequence(part);
  }

  private itemIn(section: unknown): unknown {
    const items = itemsOf(section);
    let index = this.reached.get(section) ?? 0;
    while (index < items.length && isBefore(items[index], this.offset)) index++;
    this.reached.set(section, index);
    return items[index];
  }
}

// The names that the steps before the offset leave behind.
class FinishedSteps {
  readonly names = new Map<string, Variable>();
  private readonly steps: unknown[];
  private next = 0;

  constructor(section: unknown) {
    this.steps = itemsOf(section);
  }

  finishBefore(offset: number) {
    while (
      this.next < this.steps.length &&
      isBefore(this.steps[this.next], offset)
    )
      this.finish(this.steps[this.next++]);
    return this.steps[this.next];
  }

  private finish(step: unknown) {
    if (!isMap(step) || !step.range || step.get("enabled") === false) return;
    for (const output of outputs(step)) this.names.set(output.name, output);
    if (step.has("wait_for_trigger") || step.has("wait_template"))
      this.names.set("wait", builtin("wait", "Wait result", step));
  }
}

// Mappings render in order: a value can use what is declared above it, and an
// earlier declaration of its own name. Anywhere else all of them are visible,
// even if the mapping follows the actions in YAML.
class Declarations {
  private readonly pairs: YAMLMap["items"];
  private readonly declared: (Declaration | undefined)[];
  private readonly places = new Map<string, number[]>();
  private next = 0;

  constructor(mapping: YAMLMap, detail: string) {
    this.pairs = mapping.items;
    this.declared = mapping.items.map(({ key }) => declaration(key, detail));
    for (const [index, variable] of this.declared.entries()) {
      if (!variable) continue;
      const places = this.places.get(variable.name);
      if (places) places.push(index);
      else this.places.set(variable.name, [index]);
    }
  }

  at(offset: number): Names {
    const { declared, places } = this;
    const end = this.visibleUntil(offset);
    return {
      get(name) {
        const place = places
          .get(name)
          ?.filter((index) => index < end)
          .at(-1);
        return place === undefined ? undefined : declared[place];
      },
      *values() {
        for (const variable of declared.slice(0, end))
          if (variable) yield variable;
      },
    };
  }

  private visibleUntil(offset: number) {
    while (this.next < this.pairs.length) {
      const { key, value } = this.pairs[this.next];
      if (contains(key, offset) || contains(value, offset)) return this.next;
      if (!isBefore(key, offset) || !isBefore(value, offset)) break;
      this.next++;
    }
    return this.pairs.length;
  }
}
