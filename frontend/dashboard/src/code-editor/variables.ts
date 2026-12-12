/**
 * The variables a template of an automation or a script reads, offered
 * where they are typed: the fields after `trigger.`, `this.`, `repeat.` and
 * `wait.`, a state object's fields after `trigger.to_state.`, and the names
 * of the variables, responses and fields in scope.
 *
 * Read from the draft on screen, never from the saved config. In the YAML
 * mode of Home Assistant's automation and script editors, that is the text
 * of the editor. In a field of their visual editor, the text is a template
 * alone, or the YAML of one step: the page around it holds the draft then,
 * and `visual-draft.ts` writes that as the same YAML, so the rules below are
 * there once. Anywhere else, nothing says where a template runs: nothing.
 *
 * What is in scope follows `helpers/script.py` of Home Assistant's core,
 * and offers less wherever that is not sure:
 *
 * - A `variables` step or a `response_variable` defines its names for
 *   every step after it, in its own sequence and in the ones around it.
 *   Core sets them in the scope where they were defined before, or at the
 *   top: one inside an `if` or a `choose` is there too, but only when that
 *   branch ran. Only the steps right in the sequences around the place
 *   count, and those of a `sequence` step before, which always runs to
 *   its end. Never one nested in a branch before it, nor one in another
 *   branch of a `parallel`.
 * - `repeat` is the innermost repeat whose `sequence`, `while` or `until`
 *   holds the place. Its `count` and `for_each` are rendered before it
 *   starts: those see the repeat around it.
 * - `wait` is the last wait step before the place, the same way. A wait
 *   nested in a step between could have run after it: then only what both
 *   kinds of wait have, never `wait.trigger`.
 * - `trigger` has the fields of the trigger types of the draft, all of them
 *   together. Not in the triggers themselves, which render before there is
 *   a `trigger`, except a trigger's own `variables`: those see only their
 *   own trigger. `trigger_variables` are there in the triggers, and core
 *   renders them again for the conditions and actions.
 *
 * Nowhere in a comment of Jinja or YAML, `{% raw %}`, a key, or a template
 * that makes its own name before the place, like `{% set trigger = ... %}`
 * earlier in the same value. Home Assistant's
 * own completion offers none of these names: the canary checks it stays
 * that way. The source goes into Home Assistant's completion sources the
 * way the ones of `action-help.ts` do.
 */
import type { LocalizeFunc } from "@spook/shared/hass";
import { ACTION_KEYS, completionSources, ownValue } from "./action-help";
import {
  inYamlComment,
  isName,
  isSymbol,
  jinjaCharacters,
  tokenize,
  type Token,
} from "./state-values";
import {
  JINJA_BLOCK,
  ownDefinition,
  RAW_BLOCK,
  yamlQuoteAt,
} from "./states-hints";
import { checkContext } from "./template-checks";
import {
  COMMON_TRIGGER_FIELDS,
  OBJECT_FIELDS,
  REPEAT_FIELDS,
  STATE_OBJECT_TRIGGER_FIELDS,
  TRIGGER_FIELDS,
  WAIT_FIELDS,
} from "./trigger-fields";
import { visualDraft, writeDraft, type WrittenDraft } from "./visual-draft";
import {
  mappingAt,
  readLines,
  type YamlLine,
  type YamlMapping,
} from "./yaml-place";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

// Deeper than this, and the walk down gives up.
const MAX_DEPTH = 50;

// The names only the place a template runs fills in.
const CONTEXT_NAMES = ["trigger", "this", "repeat", "wait"] as const;
type ContextName = (typeof CONTEXT_NAMES)[number];

// A statement that names what it makes before its `=` or `in`, or names
// nothing anybody reads: a name typed there is a new one.
const DEFINING_TAGS = new Set(["set", "for", "with"]);
const NAMING_TAGS = new Set([
  "macro",
  "call",
  "import",
  "from",
  "block",
  "filter",
  "extends",
  "include",
]);

// What YAML reads as false, the way Home Assistant loads it.
const FALSE = /^(?:false|no|off)$/i;

// A name a variable can have, and a trigger type that is one of the table.
const NAME = /^[A-Za-z_]\w*$/;

type RepeatKind = keyof typeof REPEAT_FIELDS;

/** Where a name comes from. */
export type NameKind = "variable" | "response" | "field";

/** The trigger types a `trigger` can come from. Undefined for one unknown. */
type TriggerTypes = (string | undefined)[];

/** What a template at a place can read, by what the draft says. */
export interface VariableScope {
  kind: "automation" | "script";
  /** Whether `this` is there: the automation or script itself. */
  this: boolean;
  /** The trigger types `trigger` comes from, when it is there. */
  trigger?: TriggerTypes;
  /** The kind of the repeat around the place, if any. */
  repeat?: RepeatKind;
  /** The last wait before the place: the trigger types of its own, if sure. */
  wait?: { trigger?: TriggerTypes };
  /** The variables, responses and fields in scope, by their name. */
  names: Map<string, NameKind>;
  /** Every name the draft defines anywhere: those win over the context. */
  everywhere: Set<string>;
  /**
   * Where the YAML value the template is in starts. A `{% set %}` or a loop
   * in that value, before the place, makes its own name; one in another
   * value of the draft does not reach here.
   */
  valueFrom: number;
}

/** What is typed at a place: a field after a chain of names, or a name. */
export interface VariablePlace {
  /** Where what is typed starts. */
  from: number;
  /**
   * Where the name at the place ends: past the cursor when it is in the
   * middle of one, like `this.st‸ate`, so a pick replaces all of it.
   */
  to: number;
  /** The names before the dot, like `["trigger", "to_state"]`; empty for a bare name. */
  chain: string[];
  scope: VariableScope;
}

/** What a completion looks like to CodeMirror. */
export interface VariableCompletion {
  label: string;
  detail?: string;
  type: "property" | "variable";
  section: string;
}

export interface VariableCompletions {
  from: number;
  to: number;
  options: VariableCompletion[];
  validFor: RegExp;
}

export interface VariablesContext {
  /** Spook's own strings, and the full key of one. */
  translate: LocalizeFunc;
  stringKey: (key: string) => string;
  /** The ghost, under everything Spook says. */
  source: string;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
}

export interface VariablesOptions {
  /** Whether the user has Spook in the code editor. */
  on: () => boolean;
  /** Spook's own strings. */
  strings: () => Promise<LocalizeFunc>;
  stringKey: (key: string) => string;
  source: string;
}

/** One item of a block list: the lines it spans, and its mapping if it has one. */
interface ListItem {
  start: number;
  end: number;
  mapping?: YamlMapping;
}

/** What a key holds on the lines below it. */
type Child =
  | { kind: "mapping"; mapping: YamlMapping }
  | { kind: "list"; items: ListItem[] };

/**
 * One step of the way from the top of the draft down to the place: a key
 * of a mapping, and for a key that holds a list, the item the place is in.
 */
interface Segment {
  mapping: YamlMapping;
  key: string;
  keyIndex: number;
  items?: ListItem[];
  at?: number;
}

/** The lines of a text, and where each of them is. */
class Lines {
  readonly lines: (YamlLine | undefined)[];
  private readonly indexes = new Map<YamlLine, number>();

  constructor(lines: (YamlLine | undefined)[]) {
    this.lines = lines;
    lines.forEach((line, index) => {
      if (line) {
        this.indexes.set(line, index);
      }
    });
  }

  indexOf(line: YamlLine): number {
    return this.indexes.get(line) ?? -1;
  }

  /** The first line after `index` that holds something. */
  nextAfter(index: number, before = this.lines.length): number {
    for (let at = index + 1; at < before; at++) {
      if (this.lines[at]) {
        return at;
      }
    }
    return -1;
  }

  /**
   * What the key on line `index` holds below it: a mapping or a list.
   * Nothing for a key with its value on its own line, like a scalar or a
   * flow collection: those are not read.
   */
  childOf(index: number): Child | undefined {
    const key = this.lines[index];
    if (!key || key.key === undefined || key.value) {
      return undefined;
    }

    const first = this.nextAfter(index);
    const line = this.lines[first];
    if (!line || line.indent < key.column) {
      return undefined;
    }

    // `actions:` with its items on its own column is fine YAML too.
    if (line.dash === line.indent) {
      return { kind: "list", items: this.listItems(first, line.indent) };
    }
    if (line.indent === key.column || line.dash >= 0) {
      return undefined;
    }

    const mapping = mappingAt(this.lines, first, line.column, -1);
    return mapping && { kind: "mapping", mapping };
  }

  /** The items of the block list whose first `-` is on line `first`. */
  private listItems(first: number, column: number): ListItem[] {
    const starts: number[] = [];
    let end = this.lines.length;

    for (let at = first; at < this.lines.length; at++) {
      const line = this.lines[at];
      if (!line || line.indent > column) {
        continue;
      }
      if (line.indent < column || line.dash !== column) {
        end = at;
        break;
      }
      starts.push(at);
    }

    return starts.map((start, number) => {
      const itemEnd = starts[number + 1] ?? end;
      return { start, end: itemEnd, mapping: this.itemMapping(start, itemEnd) };
    });
  }

  /** The mapping a list item is, if it is one. */
  private itemMapping(start: number, end: number): YamlMapping | undefined {
    const line = this.lines[start]!;
    if (line.key !== undefined) {
      // `- - a` is a list in a list, not a mapping.
      return line.dash === line.indent
        ? mappingAt(this.lines, start, line.column, line.dash)
        : undefined;
    }
    if (line.value) {
      return undefined;
    }

    // A `-` alone on its line: the mapping starts on the line below.
    const next = this.nextAfter(start, end);
    const below = this.lines[next];
    return below && below.dash < 0 && below.key !== undefined
      ? mappingAt(this.lines, next, below.column, -1)
      : undefined;
  }

  /** The keys of the mapping a key holds, with the lines they are on. */
  childKeys(mapping: YamlMapping, key: string): [string, number][] {
    const line = mapping.entries.get(key);
    const child = line && this.childOf(this.indexOf(line));
    if (child?.kind !== "mapping") {
      return [];
    }
    return [...child.mapping.entries].map(([name, entry]) => [
      name,
      this.indexOf(entry),
    ]);
  }
}

/**
 * The way from the top of the draft down to line `owner`: the keys, and the
 * list items, the line is in. Undefined where the lines do not make that
 * clear.
 */
function pathTo(lines: Lines, owner: number): Segment[] | undefined {
  const top = lines.nextAfter(-1);
  const first = lines.lines[top];
  if (!first || first.dash >= 0 || first.key === undefined) {
    return undefined;
  }

  let mapping = mappingAt(lines.lines, top, first.column, -1);
  const path: Segment[] = [];
  while (mapping && path.length < MAX_DEPTH) {
    // The key of the mapping the line is under: the last one before it.
    let found: [string, number] | undefined;
    for (const [key, line] of mapping.entries) {
      const index = lines.indexOf(line);
      if (index <= owner && (!found || index > found[1])) {
        found = [key, index];
      }
    }
    if (!found) {
      return undefined;
    }

    const segment: Segment = { mapping, key: found[0], keyIndex: found[1] };
    path.push(segment);
    if (found[1] === owner) {
      return path;
    }

    const child = lines.childOf(found[1]);
    if (child?.kind === "mapping") {
      mapping = child.mapping;
      continue;
    }
    if (child?.kind !== "list") {
      return undefined;
    }

    let at = child.items.length - 1;
    while (at >= 0 && child.items[at].start > owner) {
      at--;
    }
    const item = child.items[at];
    if (!item || owner >= item.end) {
      return undefined;
    }
    segment.items = child.items;
    segment.at = at;

    // A scalar item, like a template condition written short.
    if (!item.mapping) {
      return item.start === owner ? path : undefined;
    }
    mapping = item.mapping;
  }

  return undefined;
}

/** Whether a step or a trigger is switched off: it does not run. */
function disabled(mapping: YamlMapping): boolean {
  return FALSE.test(mapping.entries.get("enabled")?.value ?? "");
}

/** Whether a mapping is a step that performs an action. */
function performsAction(mapping: YamlMapping): boolean {
  return ACTION_KEYS.some((key) => mapping.entries.get(key)?.value);
}

/** The kind of a repeat, from its keys. Undefined for none, or several. */
function repeatKind(mapping: YamlMapping): RepeatKind | undefined {
  const kinds = Object.keys(REPEAT_FIELDS).filter((kind) =>
    mapping.entries.has(kind),
  );
  return kinds.length === 1 ? kinds[0] : undefined;
}

/** Whether a mapping names a trigger type, the new way or the old one. */
function isTrigger(mapping: YamlMapping): boolean {
  return mapping.entries.has("trigger") || mapping.entries.has("platform");
}

/** The type of one trigger, if it is one Spook can name. */
function triggerType(trigger: YamlMapping): string | undefined {
  const type = (
    trigger.entries.get("trigger") ?? trigger.entries.get("platform")
  )?.value;
  return type !== undefined && NAME.test(type) ? type : undefined;
}

/**
 * The trigger types of the triggers a key holds: a list of them, or one.
 * A type the table does not know, or one written with a template, counts
 * as unknown. The old way, `platform:`, counts too, and so do the triggers
 * of a `triggers:` inside the list.
 */
function triggerTypes(lines: Lines, keyIndex: number, depth = 0): TriggerTypes {
  const child = lines.childOf(keyIndex);
  const triggers =
    child?.kind === "list"
      ? child.items.map((item) => item.mapping)
      : child?.kind === "mapping"
        ? [child.mapping]
        : [];

  const types: TriggerTypes = [];
  for (const trigger of triggers) {
    if (!trigger) {
      types.push(undefined);
      continue;
    }
    if (disabled(trigger)) {
      continue;
    }

    const nested = trigger.entries.get("triggers");
    if (!isTrigger(trigger) && nested && depth < MAX_DEPTH) {
      types.push(...triggerTypes(lines, lines.indexOf(nested), depth + 1));
      continue;
    }
    types.push(triggerType(trigger));
  }
  return types;
}

/** Whether any line of a list item, below its own keys, starts a wait. */
function holdsWait(lines: Lines, item: ListItem): boolean {
  for (let at = item.start; at < item.end; at++) {
    const line = lines.lines[at];
    if (
      line?.key !== undefined &&
      ownValue(WAIT_FIELDS, line.key) !== undefined &&
      item.mapping?.entries.get(line.key) !== line
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Every name the draft defines somewhere: the keys under any `variables`,
 * `trigger_variables` or `fields`, and every response. Where one of those
 * is called `trigger` or `wait`, the context is not what Spook thinks.
 */
function definedEverywhere(lines: Lines): Set<string> {
  const names = new Set<string>();
  lines.lines.forEach((line, index) => {
    if (line?.key === "response_variable" && line.value) {
      names.add(line.value);
    }
    if (
      line?.key === "variables" ||
      line?.key === "trigger_variables" ||
      line?.key === "fields"
    ) {
      const child = lines.childOf(index);
      if (child?.kind === "mapping") {
        child.mapping.entries.forEach((_, name) => names.add(name));
      }
    }
  });
  return names;
}

/** Reads, step by step, what the place inside an automation or a script can read. */
class ScopeReader {
  constructor(
    private readonly lines: Lines,
    private readonly path: Segment[],
    readonly scope: VariableScope,
  ) {}

  private add(names: [string, number][], kind: NameKind) {
    for (const [name] of names) {
      this.scope.names.set(name, kind);
    }
  }

  /** The keys of what segment `at` holds, above where the place is in it. */
  private keysBefore(at: number): [string, number][] {
    const below = this.path[at + 1];
    if (!below) {
      return [];
    }
    return this.lines
      .childKeys(this.path[at].mapping, this.path[at].key)
      .filter(([, index]) => index < below.keyIndex);
  }

  /** The keys of what a key of a mapping holds, all of them. */
  private keysOf(mapping: YamlMapping, key: string): [string, number][] {
    return this.lines.childKeys(mapping, key);
  }

  readAutomation(): VariableScope | undefined {
    const [top] = this.path;
    const triggersKey =
      top.mapping.entries.get("triggers") ?? top.mapping.entries.get("trigger");
    const trigger = triggersKey
      ? triggerTypes(this.lines, this.lines.indexOf(triggersKey))
      : [];
    // Core renders the trigger variables again for every run, with the
    // variables after them: `components/automation/util.py` merges the two,
    // and the variables win a name both have.
    const triggerVariables = this.keysOf(top.mapping, "trigger_variables");
    const variables = this.keysOf(top.mapping, "variables");
    this.scope.this = true;

    switch (top.key) {
      case "triggers":
      case "trigger": {
        // A trigger's own `variables` render once it fired, with only what
        // it fired with: `trigger`, and the variables above them.
        const own = this.triggerVariables();
        if (own !== undefined) {
          this.onlyTheTrigger(own);
          return this.scope;
        }

        // The rest renders before anything triggered: with `this`, and the
        // trigger variables.
        this.add(triggerVariables, "variable");
        return this.scope;
      }

      case "trigger_variables":
        this.add(this.keysBefore(0), "variable");
        return this.scope;

      case "variables":
        this.scope.trigger = trigger;
        this.add(triggerVariables, "variable");
        this.add(this.keysBefore(0), "variable");
        return this.scope;

      case "conditions":
      case "condition":
        this.scope.trigger = trigger;
        this.add(triggerVariables, "variable");
        this.add(variables, "variable");
        return this.scope;

      case "actions":
      case "action":
        this.scope.trigger = trigger;
        this.add(triggerVariables, "variable");
        this.add(variables, "variable");
        this.sequence(0);
        return this.scope;

      default:
        return undefined;
    }
  }

  /**
   * The segment of a trigger's own `variables` the place is in, if it is in
   * one: down the triggers, a list of them or one, and the `triggers` of a
   * trigger that is a list of them itself.
   */
  private triggerVariables(from = 1): number | undefined {
    for (let at = from; at < this.path.length; at++) {
      const { mapping, key } = this.path[at];
      if (isTrigger(mapping)) {
        return key === "variables" ? at : undefined;
      }
      if (key !== "triggers") {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * A trigger's own `variables` render with only what the trigger fired
   * with: `_trigger_action_wrapper` and `action_payload_builder` of
   * `helpers/trigger/__init__.py` hand them `trigger`, and the variables
   * above them. Never `this`, nor anything of the run around them.
   */
  private onlyTheTrigger(own: number): void {
    this.scope.this = false;
    this.scope.names = new Map();
    this.scope.repeat = undefined;
    this.scope.wait = undefined;
    this.scope.trigger = [triggerType(this.path[own].mapping)];
    this.add(this.keysBefore(own), "variable");
  }

  /** Whether a step, or any step in it, waits. */
  private waits(item: ListItem): boolean {
    const own = item.mapping?.entries;
    return (
      Object.keys(WAIT_FIELDS).some((key) => own?.has(key)) ||
      holdsWait(this.lines, item)
    );
  }

  /** Whether any step a key holds, or one in them, waits. */
  private waitsUnder(key: YamlLine | undefined): boolean {
    const child = key && this.lines.childOf(this.lines.indexOf(key));
    return (
      child?.kind === "list" && child.items.some((item) => this.waits(item))
    );
  }

  /**
   * A wait that may have run after the last one known: only what every
   * wait sets is sure, never its `trigger`.
   */
  private mayHaveWaited(): void {
    if (this.scope.wait) {
      this.scope.wait = {};
    }
  }

  readScript(): VariableScope | undefined {
    const [top] = this.path;
    this.scope.this = true;
    this.add(this.keysOf(top.mapping, "fields"), "field");

    switch (top.key) {
      case "variables":
        this.add(this.keysBefore(0), "variable");
        return this.scope;

      case "sequence":
        this.add(this.keysOf(top.mapping, "variables"), "variable");
        this.sequence(0);
        return this.scope;

      default:
        return undefined;
    }
  }

  /**
   * A sequence: the steps the key of segment `at` holds. The steps before
   * the one the place is in ran before it.
   */
  private sequence(at: number): void {
    const segment = this.path[at];
    if (at === this.path.length - 1) {
      return;
    }

    for (const item of segment.items?.slice(0, segment.at) ?? []) {
      this.stepBefore(item);
    }
    this.step(at + 1);
  }

  /** What a step that ran before the place leaves behind. */
  private stepBefore(item: ListItem, depth = 0): void {
    const step = item.mapping;
    if (!step || disabled(step)) {
      return;
    }

    // A `sequence` step runs its steps, every one, and the next step waits
    // for it: `_async_step_sequence` of `helpers/script.py`. What they leave
    // behind is there after it, the same as their own.
    //
    // A condition that fails stops that sequence only, and the step after
    // it goes on: `_ConditionFail` ends the run of the sequence's own script.
    // After a condition, nothing in it is sure to have run, and a wait in
    // the rest may have replaced the one known.
    const sequence = step.entries.get("sequence");
    if (sequence && depth < MAX_DEPTH) {
      const child = this.lines.childOf(this.lines.indexOf(sequence));
      const inner = child?.kind === "list" ? child.items : [];
      const condition = inner.findIndex(
        (item) =>
          item.mapping?.entries.has("condition") && !disabled(item.mapping),
      );
      const sure = condition === -1 ? inner : inner.slice(0, condition);
      for (const item of sure) {
        this.stepBefore(item, depth + 1);
      }
      if (inner.slice(sure.length).some((item) => this.waits(item))) {
        this.mayHaveWaited();
      }
      return;
    }

    if (step.entries.has("variables") && !performsAction(step)) {
      this.add(this.keysOf(step, "variables"), "variable");
    }

    const response = step.entries.get("response_variable")?.value;
    if (response && NAME.test(response) && performsAction(step)) {
      this.scope.names.set(response, "response");
    }

    const waitForTrigger = step.entries.get("wait_for_trigger");
    if (step.entries.has("wait_template")) {
      this.scope.wait = {};
    } else if (waitForTrigger) {
      this.scope.wait = {
        trigger: triggerTypes(this.lines, this.lines.indexOf(waitForTrigger)),
      };
    } else if (this.scope.wait && holdsWait(this.lines, item)) {
      // A wait in a branch may have run after the one known: only what
      // every wait has is sure.
      this.scope.wait = {};
    }
  }

  /** The step segment `at` is in, by the key the place is under. */
  private step(at: number): void {
    const { mapping: step, key } = this.path[at];
    const below = this.path[at + 1];
    if (!below) {
      // The template of a wait template: core sets `wait` afresh before it
      // renders it, `_async_step_wait_template` of `helpers/script.py`.
      if (key === "wait_template") {
        this.scope.wait = {};
      }
      return;
    }

    switch (key) {
      case "wait_for_trigger": {
        const own = this.triggerVariables(at + 1);
        if (own !== undefined) {
          this.onlyTheTrigger(own);
        }
        return;
      }

      case "variables":
        // One after the other: a variable sees the ones above it.
        if (!performsAction(step)) {
          this.add(this.keysBefore(at), "variable");
        }
        return;

      case "sequence":
        this.sequence(at);
        return;

      case "then":
      case "else":
        if (step.entries.has("if")) {
          this.sequence(at);
        }
        return;

      case "default":
        if (step.entries.has("choose")) {
          this.sequence(at);
        }
        return;

      case "choose":
        // An option: its `sequence` is a sequence of its own.
        if (below.key === "sequence") {
          this.sequence(at + 1);
        }
        return;

      case "parallel":
        // A branch is a step, or a mapping with a `sequence`: the other
        // branches run next to it, never before it.
        this.step(at + 1);
        return;

      case "repeat": {
        const kind = repeatKind(below.mapping);
        if (!kind) {
          return;
        }

        // The body ran before every `until`, and before the body and the
        // `while` from the second time on: a wait in it may have replaced
        // the one before the repeat.
        if (
          ["sequence", "while", "until"].includes(below.key) &&
          this.waitsUnder(below.mapping.entries.get("sequence"))
        ) {
          this.mayHaveWaited();
        }

        if (below.key === "sequence") {
          this.scope.repeat = kind;
          this.sequence(at + 1);
        } else if (
          below.key === kind &&
          (kind === "while" || kind === "until")
        ) {
          this.scope.repeat = kind;
        }
        return;
      }

      default:
        return;
    }
  }
}

/**
 * The line that holds the value a template starting at `start` is in, or
 * undefined where the template is not in a value.
 */
function ownerOf(lines: Lines, text: string, start: number): number {
  const index = text.slice(0, start).split("\n").length - 1;
  const line = lines.lines[index];
  if (line) {
    return start >= line.valueFrom ? index : -1;
  }

  // A line of a block of text, or of a string over several lines: the key
  // above holds it.
  for (let at = index - 1; at >= 0; at--) {
    const above = lines.lines[at];
    if (above) {
      return above.value ? at : -1;
    }
  }
  return -1;
}

/** What a template starting at `start` of a YAML draft can read. */
export function scopeAt(
  text: string,
  start: number,
): VariableScope | undefined {
  const index = text.slice(0, start).split("\n").length - 1;
  const lines = new Lines(readLines(text, index));
  const owner = ownerOf(lines, text, start);
  const path = owner < 0 ? undefined : pathTo(lines, owner);
  if (!path) {
    return undefined;
  }

  const top = path[0].mapping.entries;
  const holds = (key: string) => {
    const line = top.get(key);
    return line !== undefined && !line.value;
  };
  const automation =
    holds("triggers") ||
    holds("trigger") ||
    holds("actions") ||
    holds("action");
  const script = holds("sequence");
  if (automation === script) {
    return undefined;
  }

  const reader = new ScopeReader(lines, path, {
    kind: automation ? "automation" : "script",
    this: false,
    names: new Map(),
    everywhere: definedEverywhere(lines),
    valueFrom: lines.lines[owner]!.valueFrom,
  });
  return automation ? reader.readAutomation() : reader.readScript();
}

/** What a template alone can read: all of its text is the value. */
function templateScope(around: WrittenDraft): VariableScope | undefined {
  const scope = scopeAt(around.text, around.position);
  return scope && { ...scope, valueFrom: 0 };
}

/**
 * What is typed at the end of `tokens`: a chain of names and the field
 * after it, or a bare name. Undefined where a name typed there is no
 * variable read, like after a `|`, or one being made.
 */
function typedAt(
  tokens: Token[],
  position: number,
): { from: number; chain: string[] } | undefined {
  let at = tokens.length - 1;
  let from = position;

  const last = tokens[at];
  if (isName(last) && last.to === position) {
    from = last.from;
    at--;
  } else if (!(isSymbol(last, ".") && last.to === position)) {
    return undefined;
  }

  // The names before, each with its dot: `trigger.to_state.‸`.
  const chain: string[] = [];
  while (isSymbol(tokens[at], ".")) {
    const name = tokens[at - 1];
    if (!isName(name)) {
      return undefined;
    }
    chain.unshift(name.value);
    at -= 2;
  }

  const before = tokens[at];
  if (
    isSymbol(before, "|") ||
    isSymbol(before, "{%") ||
    isName(before, "is") ||
    (isName(before, "not") && isName(tokens[at - 1], "is"))
  ) {
    return undefined;
  }

  // In `{% set x = ... %}` and `{% for x in ... %}`, the names before the
  // `=` or `in` are being made. `{% macro %}` and the like name nothing.
  let opening = at;
  while (opening >= 0 && !isSymbol(tokens[opening], "{%")) {
    opening--;
  }
  const tag = tokens[opening + 1];
  if (opening >= 0 && isName(tag)) {
    if (NAMING_TAGS.has(tag.value)) {
      return undefined;
    }
    const made = tokens
      .slice(opening + 2, at + 1)
      .some((token) => isSymbol(token, "=") || isName(token, "in"));
    if (DEFINING_TAGS.has(tag.value) && !made) {
      return undefined;
    }
  }

  return { from, chain };
}

/**
 * The place a variable is typed at, in a template of a YAML draft of an
 * automation or a script. Undefined anywhere else. With `around`, the text is
 * a template alone, and that is the draft it is a value of.
 */
export function variablePlaceAt(
  text: string,
  position: number,
  around?: WrittenDraft,
): VariablePlace | undefined {
  // Comments and the text of `{% raw %}` are blanked, keeping every
  // position: a template in there is no template.
  const code = text.replace(RAW_BLOCK, (raw) => " ".repeat(raw.length));

  for (const block of code.matchAll(JINJA_BLOCK)) {
    const start = block.index ?? 0;
    const closed = /(?:\}\}|%\})$/.test(block[0]);
    const end = start + block[0].length - (closed ? 2 : 0);
    if (position <= start + 1 || position > end) {
      continue;
    }

    const yamlQuote = around ? undefined : yamlQuoteAt(text, start);
    if (!around && inYamlComment(text, start, yamlQuote)) {
      return undefined;
    }

    const characters = jinjaCharacters(
      code.slice(start, position),
      start,
      yamlQuote,
    );
    const typed = characters && typedAt(tokenize(characters), position);
    if (!typed) {
      return undefined;
    }

    const scope = around ? templateScope(around) : scopeAt(text, start);
    const rest = /^\w*/.exec(code.slice(position))?.[0] ?? "";
    return scope && { ...typed, to: position + rest.length, scope };
  }

  return undefined;
}

/** Whether a name of the context is what Spook thinks it is, at a place. */
function contextHolds(
  name: ContextName,
  scope: VariableScope,
  before: string,
): boolean {
  if (
    scope.names.has(name) ||
    scope.everywhere.has(name) ||
    ownDefinition(name).test(before)
  ) {
    return false;
  }

  switch (name) {
    case "trigger":
      return scope.trigger !== undefined;
    case "this":
      return scope.this;
    case "repeat":
      return scope.repeat !== undefined;
    case "wait":
      return scope.wait !== undefined;
  }
}

/** A field to offer, and what it says next to it. */
interface Field {
  name: string;
  detail?: string;
}

const plain = (names: string[]): Field[] => names.map((name) => ({ name }));

/** The types of a trigger that set a field, of those Spook knows. */
function typesSetting(types: TriggerTypes, field: string): string[] {
  return [...new Set(types)].filter(
    (type): type is string =>
      type !== undefined &&
      (ownValue(TRIGGER_FIELDS, type) ?? []).includes(field),
  );
}

/**
 * The fields at the end of a chain under a trigger: `trigger.‸`,
 * `trigger.to_state.‸` or `trigger.to_state.context.‸`. Each field of
 * `trigger` says which types set it, or `every` for the ones all have.
 * Undefined when the chain goes somewhere Spook does not know.
 */
function underTrigger(
  types: TriggerTypes,
  chain: string[],
  every: string | undefined,
): Field[] | undefined {
  if (!chain.length) {
    const fields: Field[] = COMMON_TRIGGER_FIELDS.map((name) => ({
      name,
      detail: every,
    }));
    const known = new Set(COMMON_TRIGGER_FIELDS);
    for (const type of types) {
      for (const name of (type && ownValue(TRIGGER_FIELDS, type)) || []) {
        if (!known.has(name)) {
          known.add(name);
          fields.push({ name, detail: typesSetting(types, name).join(", ") });
        }
      }
    }
    return fields;
  }

  const [field, ...rest] = chain;
  return STATE_OBJECT_TRIGGER_FIELDS.has(field) &&
    typesSetting(types, field).length
    ? underObject("state", rest)
    : undefined;
}

/** The fields of an object, or of its `context` when the chain says so. */
function underObject(
  kind: "state" | "state_dict",
  chain: string[],
): Field[] | undefined {
  if (!chain.length) {
    return plain(OBJECT_FIELDS[kind]);
  }
  return chain.length === 1 && chain[0] === "context"
    ? plain(OBJECT_FIELDS.context)
    : undefined;
}

/** The fields at the end of a chain under a name of the context. */
function fieldsUnder(
  root: ContextName,
  chain: string[],
  scope: VariableScope,
  every: string | undefined,
): Field[] | undefined {
  switch (root) {
    case "trigger":
      return scope.trigger && underTrigger(scope.trigger, chain, every);

    case "this":
      return underObject("state_dict", chain);

    case "repeat":
      return scope.repeat && !chain.length
        ? plain(REPEAT_FIELDS[scope.repeat])
        : undefined;

    case "wait": {
      const { wait } = scope;
      if (!wait) {
        return undefined;
      }
      if (!chain.length) {
        return plain(
          WAIT_FIELDS[wait.trigger ? "wait_for_trigger" : "wait_template"],
        );
      }
      return chain[0] === "trigger" && wait.trigger
        ? underTrigger(wait.trigger, chain.slice(1), every)
        : undefined;
    }
  }
}

const isContextName = (name: string): name is ContextName =>
  (CONTEXT_NAMES as readonly string[]).includes(name);

/** What to offer at a place: the fields or names that fit there. */
export function variableCompletions(
  place: VariablePlace,
  code: string,
  context: VariablesContext,
): VariableCompletions | undefined {
  const { scope, chain } = place;
  // Only the value the place is in, up to it, can make a name of its own.
  const before = code.slice(scope.valueFrom, place.from);
  const translate = (key: string) =>
    context.translate(context.stringKey(`variables.${key}`)) || undefined;
  const options: VariableCompletion[] = [];

  if (!chain.length) {
    for (const name of CONTEXT_NAMES) {
      if (contextHolds(name, scope, before)) {
        options.push({
          label: name,
          detail: translate(name === "this" ? `this_${scope.kind}` : name),
          type: "variable",
          section: context.source,
        });
      }
    }

    for (const [name, kind] of scope.names) {
      options.push({
        label: name,
        detail: translate(kind),
        type: "variable",
        section: context.source,
      });
    }
  } else {
    const [root, ...rest] = chain;
    const fields =
      isContextName(root) && contextHolds(root, scope, before)
        ? fieldsUnder(root, rest, scope, translate("every_trigger"))
        : undefined;

    for (const { name, detail } of fields ?? []) {
      options.push({
        label: name,
        detail,
        type: "property",
        section: context.source,
      });
    }
  }

  return options.length
    ? { from: place.from, to: place.to, options, validFor: /^\w*$/ }
    : undefined;
}

/** A place in an editor, and the text its positions are in. */
interface EditorPlace {
  place: VariablePlace;
  text: string;
  /** What a position in the editor is behind on one in the text. */
  shift: number;
}

/** The place a variable is typed at in an editor, whatever it holds. */
function placeInEditor(
  editor: CodeEditorElement,
  text: string,
  position: number,
): EditorPlace | undefined {
  const yaml = editor.mode === "yaml";
  const visual = visualDraft(editor);

  if (!visual) {
    // The YAML mode of the automation and script editors. It has to be the
    // editor of the kind of draft: another YAML editor with a `sequence:`
    // is no script.
    const place = yaml ? variablePlaceAt(text, position) : undefined;
    return place && checkContext(editor).kind === place.scope.kind
      ? { place, text, shift: 0 }
      : undefined;
  }

  if (!yaml) {
    const around = writeDraft(visual.config);
    const place = around && variablePlaceAt(text, position, around);
    return place && { place, text, shift: 0 };
  }

  // YAML of a part of the draft, like a step: read where it is in it.
  const written = writeDraft(visual.config, text, position);
  const place = written && variablePlaceAt(written.text, written.position);
  return (
    place && { place, text: written.text, shift: written.position - position }
  );
}

/**
 * Adds the completions to an editor. Each asks, every time, whether the
 * switch is on, and where in an automation or a script the editor is.
 */
export function installVariables(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: VariablesOptions,
): void {
  const complete = async (completion: any) => {
    try {
      const { mode } = editor;
      if (!options.on() || (mode !== "yaml" && mode !== "jinja2")) {
        return null;
      }

      const found = placeInEditor(
        editor,
        completion.state.doc.toString(),
        completion.pos,
      );
      if (!found) {
        return null;
      }

      // Without Spook's strings, the completions go without their detail.
      // The switch or the mode may have changed while they loaded.
      const translate = await options.strings().catch(() => () => "");
      if (!options.on() || editor.mode !== mode) {
        return null;
      }

      const { place, text, shift } = found;
      const code = text.replace(RAW_BLOCK, (raw) => " ".repeat(raw.length));
      const completions = variableCompletions(place, code, {
        translate,
        stringKey: options.stringKey,
        source: options.source,
      });
      return completions
        ? {
            ...completions,
            from: completions.from - shift,
            to: completions.to - shift,
          }
        : null;
    } catch {
      return null;
    }
  };

  // Once a view: the array is the editor's own.
  completionSources(codemirror, view.state)?.push(complete);
}
