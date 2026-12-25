import { validLinkId } from "../../connection/entity-link.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  facts,
  moment,
  text,
  texts,
  type Fact,
  type Named,
} from "../why/facts.ts";

// What the home says a draft would do: facts, never sentences. They are worded
// where they are shown, in the language of who reads them. What an answer
// leaves open has no value here to show by accident.

// Every reason the home can give, with what each comes with. The home has the
// same table in custom_components/spook/dry_run/why.py, and a test there holds
// the two together, both ways.
const codes = {
  // Not of the home. It stands in for a reason this extension does not know,
  // of a newer Spook. All it says is that Spook cannot tell from here on.
  not_told: {},
  home_assistant: { said: "text" },
  stop_with_error: { message: "text" },
  reads_unknown: { name: "text", because: "reason" },
  reads_changed: { entity_id: "text", because: "reason" },
  reads_house: { because: "reason" },
  reads_clock: { because: "reason" },
  no_trigger_given: {},
  not_there_yet: {},
  context_of_a_run: {},
  trigger_data_not_given: {},
  trigger_data_partly_known: {},
  set_by_a_trigger: {},
  drawn: {},
  response: { step: "text" },
  response_if_any: { step: "text" },
  wait_for_the_house: {},
  wait_for_something: {},
  set_by_a_waited_trigger: { step: "text" },
  step_changes: { step: "text" },
  step_may_change: { step: "text" },
  step_waits: { step: "text" },
  step_hands_over: { step: "text", field: "text" },
  step_calls: { step: "text", action: "text" },
  step_fires: { step: "text", event: "text" },
  step_runs: { step: "text" },
  step_starts: { step: "text", entity_id: "text" },
  step_goes_on: { step: "text" },
  state_of_now: {},
  how_long_at_another_time: {},
  condition_at_another_time: { kind: "text" },
  clock_not_pretended: {},
  scene_not_walked: {},
  device_action_not_walked: {},
  event_not_walked: {},
  parallel_not_walked: {},
  repeat_not_walked: {},
  step_kind_unknown: { kind: "text" },
  enabled_drawn: {},
  enabled_unknown: { because: "reason" },
  response_may_be_missing: { because: "reason" },
  runs_something_else: { action: "text" },
  changes_the_setup: { action: "text" },
  toggles_itself: { because: "reason" },
  may_turn_itself_off: { because: "reason" },
  stop_actions_unclear: {},
  condition_reads_unknown: { kind: "text" },
  value_template_reads_unknown: {},
  template_draws: {},
  condition_draws: { kind: "text" },
  duration_drawn: { key: "text" },
  duration_unknown: { key: "text", because: "reason" },
  may_time_out: {},
  wait_draws: {},
  times_out_unknown: { because: "reason" },
  waits_forever: {},
  rounds_unknown: { because: "reason" },
  too_many_rounds: { rounds: "number" },
  script_calls_itself: { entity_id: "text" },
  scripts_too_deep: { entity_id: "text", depth: "number" },
  too_many_steps: { entity_id: "text" },
  script_not_opened: { entity_id: "text" },
  script_unreadable: { entity_id: "text", because: "reason" },
  script_fields_unknown: { entity_id: "text", because: "reason" },
  script_may_run_already: { entity_id: "text", because: "reason" },
  script_runs_already: { entity_id: "text", mode: "text" },
  script_turns_this_off: { entity_id: "text" },
  action_unknown: { because: "reason" },
  target_unknown: { because: "reason" },
  target_may_be_invalid: {},
  features_unknown: { entity_id: "text", action: "text", because: "reason" },
  features_unreadable: {},
  data_may_be_refused: { because: "reason" },
  entity_may_refuse: { entity_id: "text", because: "reason" },
  data_unknown: { because: "reason" },
  replaces_with_unknown: { because: "reason" },
  no_rule_no_entity: { action: "text" },
  variable_draws: { name: "text" },
  no_rule: { action: "text" },
  no_options: { entity_id: "text" },
  is_a_group: { entity_id: "text" },
  data_handed_on: { action: "text", handed_to: "text" },
  other_domain: { entity_id: "text", domain: "text", action: "text" },
  text_may_be_refused: { entity_id: "text" },
  amount_may_be_refused: { action: "text" },
  preset_modes_not_reported: { entity_id: "text", value: "value" },
  field_missing: { field: "text" },
  range_not_reported: { entity_id: "text" },
  options_not_reported: { entity_id: "text" },
  text_may_be_left_alone: { entity_id: "text" },
  step_with_amount: { action: "text" },
  step_not_reported: { entity_id: "text" },
  steps_from_where_it_is: { action: "text", entity_id: "text" },
  asks_for_more: { field: "text" },
  steps_brightness: {},
  brightness_no_number: {},
  default_profile: {},
  color_temperature_as_color: {},
  color_temperature_out_of_range: {},
  notification_text_unknown: { because: "reason" },
  clears_a_phone: { tag: "value" },
  replaces_on_a_phone: { tag: "value" },
  response_not_defined: { name: "text" },
  no_time_period: { key: "text", because: "reason" },
  timed_out: {},
  action_not_found: { action: "text" },
  only_gives_a_response: {},
  gives_no_response: {},
  features_missing: { entity_id: "text", action: "text" },
  outside_the_range: {
    value: "value",
    entity_id: "text",
    min: "value",
    max: "value",
  },
  not_an_option: { value: "value", entity_id: "text" },
  not_a_preset_mode: { value: "value", entity_id: "text" },
  count_no_number: { value: "value" },
  items_no_list: {},
  script_response_no_mapping: { entity_id: "text" },
  trigger_variables_fail: { because: "reason" },
  turns_itself_off: {},
  error_passed_over: {},
  alerts_again: { tag: "value" },
  ends_this_sequence: {},
  ends_this_round: {},
  ends_this_script: {},
  is_off: {},
  runs_already: {},
  trigger_disabled: { index: "number" },
  trigger_not_just_now: { entity_id: "text", state: "text" },
  fields_not_given: { names: "texts" },
  not_assumed: { entity_id: "text" },
  may_reach_this: { action: "text", entity_id: "text" },
  may_reach_any: { action: "text" },
  handed_over: { action: "text", entity_id: "text" },
  too_slow: {},
  devices_not_loaded: { names: "texts" },
  not_saved: {},
  not_managed: {},
  saved_unreadable: {},
  no_such_trigger_saved: {},
  invalid: { because: "reason" },
  invalid_no_reason: {},
  no_trigger_with_id: { id: "value" },
  which_trigger: {},
  no_trigger_at: { count: "number", index: "number" },
  which_entity: { key: "text" },
  not_a_moment: { key: "text" },
  not_an_entity_id: { asked: "value" },
  assume_unknown_keys: { entity_id: "text", names: "texts" },
  assume_no_attributes: { entity_id: "text" },
  assume_no_state: { entity_id: "text" },
} as const satisfies Record<string, Record<string, keyof Held>>;

type Held = {
  text: string;
  number: number;
  texts: string[];
  // Whatever somebody wrote there.
  value: unknown;
  reason: Reason;
};

export type Code = keyof typeof codes;

export type FactsOf<C extends Code> = {
  -readonly [
    Name in keyof (typeof codes)[C]
  ]: (typeof codes)[C][Name] extends keyof Held
    ? Held[(typeof codes)[C][Name]]
    : never;
};

export type Reason = {
  [C in Code]: { code: C; facts: FactsOf<C> };
}[Code];

// What has words for all of them. One that is forgotten is a type error.
export type Worded = { [C in Code]: (facts: FactsOf<C>) => string };

// A value of the run. Where part of it is not known, that part is null in it,
// and `unknown` says where, by its keys, and why.
export type Value =
  | { known: "all"; value: unknown; cut: boolean }
  | {
      known: "partly";
      value: unknown;
      unknown: { at: (string | number)[]; why: Reason }[];
      cut: boolean;
    }
  | { known: "nothing"; why: Reason };

export type Change = { what: string; from: unknown; to: unknown };

export type Verdict =
  | {
      is:
        | "already"
        | "every_run"
        | "missing"
        | "passed_by"
        | "refuses"
        | "skipped_unavailable";
    }
  | { is: "changes"; changes: Change[] }
  | { is: "unknown"; why: Reason };

export type Condition = {
  // Of the condition in the YAML, as in a trace.
  path: string;
  kind: string;
  parts: Condition[];
  // What it saw. Not there when it looked at nothing worth a word.
  saw?: Value;
  templateErrors: Reason[];
} & (
  | { says: "yes" }
  | { says: "no"; error?: Reason }
  | { says: "unknown"; why: Reason }
  // Disabled, which counts as a yes, or not needed for the answer.
  | { says: "skipped"; because: "disabled" | "not_needed" }
);

type StepBase = {
  path: string;
  // A step that is disabled says only that.
  disabled: boolean;
  note?: Reason;
  // It goes wrong here, and the run goes on after it.
  passedOver?: Reason;
  // The sequence it is in ends here, and the run goes on after that. The same
  // for a round of a loop, and for a script that a step calls.
  endsSequence?: Reason;
  // Which round this is, of each loop it is in, from the outermost in. The
  // same path is there again for the next one. Not there outside of a loop.
  rounds?: number[];
  // It is in a script nobody waits for. When it happens next to the steps
  // after the one that started it, is not known.
  background?: boolean;
};

// What comes of a script that a step calls. Its steps are among those of the
// run, right after the one that calls it.
export type ScriptRun = { id: string } &
  // `waits`: it can be running already, and is then done with that first.
  ({ runs: true; waits?: boolean; end: End } | { runs: false; why: Reason });

const repeats = ["count", "for_each", "while", "until"] as const;

type Waiting = {
  // True, false, or null: it depends on what the home does.
  waits?: boolean | null;
  timeout?: number;
  goesOnAfterTimeout?: boolean;
};

export type Step = StepBase &
  (
    | {
        kind: "call_service";
        // Not there when which action it calls is not known.
        action?: string;
        data?: Value;
        entities: (Verdict & { id: string })[];
        // About the call itself, when it aims at no entity.
        verdict?: Verdict;
        // Not there for a call that runs no script.
        scripts?: ScriptRun[];
      }
    | { kind: "condition"; checked: Condition[] }
    | {
        kind: "if";
        checked: Condition[];
        takes: "then" | "else" | "none" | undefined;
      }
    | {
        kind: "choose";
        checked: Condition[];
        // The number of the option, from 0. Not there when Spook cannot tell.
        takes: number | "default" | "none" | undefined;
      }
    | {
        kind: "repeat";
        by: (typeof repeats)[number] | undefined;
        // How often it goes round. Not there when that is not known.
        times?: number;
        // The last round the walk got to, which it may not have finished.
        walked: number;
        // What it goes over, for `for_each`.
        items?: Value;
        // Of `while` and `until`: the last time those were checked.
        checked: Condition[];
      }
    | ({ kind: "delay"; seconds?: number } & Waiting)
    | ({
        kind: "wait_template";
        trueNow?: boolean;
        why?: Reason;
      } & Waiting)
    | ({ kind: "wait_for_trigger"; triggers?: Value } & Waiting)
    | {
        kind: "event";
        event: string;
        data?: Value;
        // What listens for it can do anything.
        listened?: Reason;
        templateErrors: Reason[];
      }
    | { kind: "variables"; variables?: Value }
    | { kind: "stop"; message?: string }
    | { kind: "set_conversation_response"; response?: Value }
    // One without more to tell, or of a kind this extension does not know.
    | { kind: "other"; name: string }
  );

export type End =
  | { how: "finished" }
  | ({ rounds?: number[] } & (
      | {
          how: "stopped";
          at: string;
          message?: string;
          why?: Reason;
          response?: Value;
        }
      | { how: "error"; at: string; error: Reason }
      | { how: "condition_failed"; at: string }
      // The run goes on after this. What it does then, nobody knows.
      | { how: "cannot_tell"; at?: string; why: Reason }
    ));

const doors = [
  "alarm",
  "cover",
  "door",
  "garage",
  "gate",
  "lock",
  "valve",
] as const;

// `cover` is one that does not say what it covers: a blind, or a garage.
export type Door = (typeof doors)[number];

export type DoorReached = {
  at: string;
  // The first round that does this to it.
  rounds?: number[];
  action: string;
  id: string;
  door: Door | undefined;
  // The group it is reached through.
  through?: string;
  verdict: Verdict;
};

export type DoorMaybe = {
  at: string;
  // Not there when which action it is, is not known.
  action?: string;
  // Not there when it can be any: what the call aims at is not known.
  id?: string;
  door?: Door;
  through?: string;
  why: Reason;
};

export type LookedAt = { at: string } & (
  | {
      about: "state";
      id: string;
      state: string;
      // What it really is, when the state was pretended.
      really?: string;
      pretended: boolean;
      // The state of now, at another time. That stopped the walk.
      ofNow: boolean;
    }
  | {
      about: "attribute";
      id: string;
      attribute: string;
      // Not there when the entity has no such attribute.
      value?: Value;
      really?: unknown;
      pretended: boolean;
    }
  | { about: "all_attributes"; id: string; pretended: boolean }
  | {
      about: "since";
      id: string;
      since: number;
      pretended: boolean;
      ofNow: boolean;
    }
  // Home Assistant has no such entity.
  | { about: "missing"; id: string }
  | {
      about: "clock";
      clock: number;
      // What time it really was, when the clock was pretended.
      really?: number;
    }
);

export type Run = {
  steps: Step[];
  end: End;
  changes: "something" | "nothing" | "unknown";
  // Why it can turn out otherwise. Empty: as sure as it gets.
  unsure: Reason[];
  notes: Reason[];
  doors: DoorReached[];
  mayReach: DoorMaybe[];
  asksForTrigger: boolean;
  // Not there when it has none, or the walk never got to them.
  conditions?:
    | { says: "yes" | "no" | "unknown"; checked: Condition[] }
    | { says: "skipped" };
  variables?: Value;
  trigger?: { data: Value; notGiven: string[] };
  lookedAt: LookedAt[];
  // Of the values that were pretended: which were read, which were not, and
  // which Home Assistant has no entity for.
  assumed: { read: string[]; notRead: string[]; notFound: string[] };
  // What was too much to answer with: entities, steps, or what it looked at.
  limits: string[];
};

const differs = [
  "action",
  "conversation",
  "data",
  "delay",
  "effect",
  "entities",
  "event",
  "stop",
  "timeout",
  "verdict",
  "wait",
] as const;

// What of a step can be otherwise in the other version.
export type Differs = (typeof differs)[number];

export type Difference =
  | {
      what: "conditions";
      saved: boolean | null;
      draft: boolean | null;
    }
  | { what: "only"; in: "saved" | "draft"; path: string }
  | { what: "branch" | "order"; saved: string; draft: string }
  | { what: "step"; saved: string; draft: string; different: Differs[] }
  | { what: "end" }
  // A difference this extension has no name for. It is one all the same.
  | { what: "other" };

export type Compared =
  | { how: "not_compared"; why: Reason }
  | {
      // `same` is only about these values, unless the text is the same too.
      how: "same" | "different" | "unknown";
      identical: boolean;
      differences: Difference[];
      // Steps that may differ: one of the two is not known.
      notKnown: { saved: string; draft: string; different: Differs[] }[];
      // Where the comparison ends, when one of the two cannot tell. By the
      // step in each version, not there when that one does not stop there.
      until?: { saved?: string; draft?: string };
    };

export type Trigger = {
  index: number;
  path: string;
  platform?: string;
  id?: string;
  alias?: string;
  // Not there when a template decides.
  enabled?: boolean;
  watches: string[];
};

export type Field = {
  key: string;
  name?: string;
  required: boolean;
  given: boolean;
  default?: Value;
  selector?: Value;
};

export type Saved =
  | { there: false; why: Reason }
  | {
      there: true;
      revision: string;
      // Whether what was walked is the saved version.
      same: boolean;
      // Whether Home Assistant runs the saved version.
      loaded: boolean;
    };

// The version Home Assistant has loaded, when that is the one that was walked.
export type Loaded = {
  revision: string;
  // Whether the text that was sent along is that version. Never claimed when
  // there was no text to hold next to it.
  same: boolean;
};

export type DoorName = Named & { door?: Door };

type Common = {
  kind: Kind;
  // When the home was asked. The answer is as old as that.
  askedAt: number;
  timeZone: string;
  key?: string;
  // The automation or script it is about, when Home Assistant has it.
  id?: string;
  name?: string;
  saved?: Saved;
  loaded?: Loaded;
  entities: Map<string, DoorName>;
};

export type DryRunAnswer = Common &
  (
    | {
        told: "nothing";
        why: Reason;
        // Where in the YAML, when it does not validate.
        path?: (string | number)[];
      }
    | {
        // Checking it can set these up, or install what they need.
        told: "asks";
        integrations: {
          domain: string;
          name: string;
          steps: string[];
          savedSteps: string[];
        }[];
      }
    | {
        told: "run";
        run: Run;
        // The time that was pretended.
        at?: number;
        savedRun?: Run;
        compared?: Compared;
        triggers: Trigger[];
        fields: Field[];
        blueprint?: string;
      }
  );

export type Kind = "automation" | "script";

// What the home is asked, with `spook/editor/dry_run`. Left out: the saved
// version is walked, as now, with no trigger, and nothing is set up.
export type DryRunQuestion = {
  kind: Kind;
  key?: string;
  config?: Record<string, unknown>;
  // Walk what Home Assistant has loaded, also what is written by hand. The
  // text is then only held next to it, and the answer has no text of either.
  loaded?: boolean;
  // Started by one of its triggers, or by somebody who runs it.
  trigger?:
    { index: number; data?: Record<string, unknown> } | { by_hand: true };
  variables?: Record<string, unknown>;
  skip_conditions?: boolean;
  assume?: Record<
    string,
    string | { state?: string; attributes?: Record<string, unknown> }
  >;
  at?: string;
  // The integrations it may set up or install to check their devices.
  check_devices?: string[];
  compare?: boolean;
};

export type Place = {
  // The step of what was walked itself. That is all there is to point at in
  // the open file: for a step in a script, the one that calls it.
  here: string;
  // The script it is in, the last one when they call each other, and the path
  // in there. Not there for a step of what was walked itself.
  script?: { id: string; path: string };
};

const inScript = "script.";

// Where the step at a path is written. One in a script that is called starts
// with the step that calls it, and then the script, like
// `action/2/script.wake_up/sequence/0`.
export function placeOf(path: string): Place {
  const parts = path.split("/");
  const scripts = parts.map((part) => part.startsWith(inScript));
  const first = scripts.indexOf(true);
  if (first === -1) return { here: path };

  const last = scripts.lastIndexOf(true);
  return {
    here: parts.slice(0, first).join("/"),
    script: { id: parts[last], path: parts.slice(last + 1).join("/") },
  };
}

const notTold: Reason = { code: "not_told", facts: {} };

function unreadable(): never {
  throw new Error(t("Spook gave an answer this extension cannot read."));
}

function heldAs(kind: keyof Held, value: unknown): unknown {
  switch (kind) {
    case "text":
      return typeof value === "string" ? value : undefined;
    case "number":
      return typeof value === "number" ? value : undefined;
    case "texts":
      return Array.isArray(value) ? texts(value) : undefined;
    case "reason":
      return reason(value);
    case "value":
      return value;
  }
}

// A reason whose facts are not what its words need says no more than one that
// is not known.
export function reason(value: unknown): Reason {
  if (!mapping(value) || typeof value.code !== "string") return notTold;
  if (!Object.hasOwn(codes, value.code)) return notTold;

  const code = value.code as Code;
  const given = mapping(value.facts) ? value.facts : {};
  const held: Fact = {};
  for (const [name, kind] of Object.entries<keyof Held>(codes[code])) {
    if (!Object.hasOwn(given, name)) return notTold;
    held[name] = heldAs(kind, given[name]);
    if (held[name] === undefined) return notTold;
  }
  return { code, facts: held } as Reason;
}

function maybeReason(value: unknown) {
  return value === undefined ? undefined : reason(value);
}

function reasons(value: unknown): Reason[] {
  return Array.isArray(value) ? value.map(reason) : [];
}

function valueOf(value: unknown): Value | undefined {
  if (value === undefined) return undefined;
  if (!mapping(value) || !Object.hasOwn(value, "value"))
    return { known: "nothing", why: notTold };

  const cut = value.cut === true;
  const unknown = facts(value.unknown).map(({ at, why }) => ({
    at: Array.isArray(at) ? (at as (string | number)[]) : [],
    why: reason(why),
  }));
  const all = unknown.find(({ at }) => !at.length);
  if (all) return { known: "nothing", why: all.why };
  if (unknown.length)
    return { known: "partly", value: value.value, unknown, cut };
  return { known: "all", value: value.value, cut };
}

function verdict(value: Fact): Verdict {
  switch (value.is) {
    case "already":
    case "every_run":
    case "missing":
    case "passed_by":
    case "refuses":
    case "skipped_unavailable":
      return { is: value.is };
    case "changes":
      return {
        is: "changes",
        changes: facts(value.changes).map(({ what, from, to }) => ({
          what: text(what) ?? "",
          from,
          to,
        })),
      };
    default:
      return { is: "unknown", why: reason(value.why) };
  }
}

function condition(value: Fact): Condition {
  const about = {
    path: text(value.path) ?? unreadable(),
    kind: text(value.condition) ?? "",
    parts: facts(value.parts).map(condition),
    saw: valueOf(value.saw),
    templateErrors: reasons(value.template_errors),
  };
  if (value.skipped === "disabled" || value.skipped === "not_needed")
    return { ...about, says: "skipped", because: value.skipped };
  if (value.result === true) return { ...about, says: "yes" };
  if (value.result === false)
    return { ...about, says: "no", error: maybeReason(value.error) };
  return { ...about, says: "unknown", why: reason(value.unknown) };
}

function waiting(value: Fact): Waiting {
  return {
    waits:
      value.waits === null || typeof value.waits === "boolean"
        ? value.waits
        : undefined,
    timeout: seconds(value.timeout),
    goesOnAfterTimeout: maybe(value.continue_on_timeout),
  };
}

function seconds(value: unknown) {
  return typeof value === "number" ? value : undefined;
}

function maybe(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

// Left out outside of a loop, so what is said of most runs stays as short.
function inRounds(value: unknown): { rounds?: number[] } {
  return Array.isArray(value) &&
    value.every((round) => typeof round === "number")
    ? { rounds: value as number[] }
    : {};
}

function scriptRun(value: Fact): ScriptRun[] {
  const id = text(value.entity_id);
  if (id === undefined) return [];
  if (value.not_started !== undefined)
    return [{ id, runs: false, why: reason(value.not_started) }];
  const waits = value.waits === true ? { waits: true } : {};
  return [{ id, runs: true, ...waits, end: end(value.end) }];
}

function step(value: Fact): Step {
  const about: StepBase = {
    path: text(value.path) ?? unreadable(),
    disabled: value.skipped === "disabled",
    note: maybeReason(value.note),
    passedOver: value.continues === true ? reason(value.error) : undefined,
    endsSequence: maybeReason(value.ends),
    ...inRounds(value.rounds),
    ...(value.background === true ? { background: true } : {}),
  };
  const checked = facts(value.checked).map(condition);

  switch (value.kind) {
    case "call_service":
      return {
        ...about,
        kind: value.kind,
        action: text(value.call),
        data: valueOf(value.data),
        entities: facts(value.entities).flatMap((entity) => {
          const id = text(entity.entity_id);
          return id ? [{ id, ...verdict(entity) }] : [];
        }),
        verdict: mapping(value.verdict) ? verdict(value.verdict) : undefined,
        ...(value.runs === undefined
          ? {}
          : { scripts: facts(value.runs).flatMap(scriptRun) }),
      };
    case "condition":
      return { ...about, kind: value.kind, checked };
    case "if":
      return {
        ...about,
        kind: value.kind,
        checked,
        takes:
          value.if === "then" || value.if === "else" || value.if === "none"
            ? value.if
            : undefined,
      };
    case "choose":
      return {
        ...about,
        kind: value.kind,
        checked,
        takes:
          value.choose === "default" ||
          value.choose === "none" ||
          typeof value.choose === "number"
            ? value.choose
            : undefined,
      };
    case "repeat":
      return {
        ...about,
        kind: value.kind,
        by: repeats.find((one) => one === value.repeat),
        times: typeof value.times === "number" ? value.times : undefined,
        walked: typeof value.walked === "number" ? value.walked : 0,
        items: valueOf(value.items),
        checked,
      };
    case "delay":
      return {
        ...about,
        ...waiting(value),
        kind: value.kind,
        seconds: seconds(value.delay),
      };
    case "wait_template":
      return {
        ...about,
        ...waiting(value),
        kind: value.kind,
        trueNow: maybe(value.true_now),
        why: maybeReason(value.unknown),
      };
    case "wait_for_trigger":
      return {
        ...about,
        ...waiting(value),
        kind: value.kind,
        triggers: valueOf(value.wait_for_trigger),
      };
    case "event":
      return {
        ...about,
        kind: value.kind,
        event: text(value.event) ?? "",
        data: valueOf(value.data),
        listened: maybeReason(value.listened),
        templateErrors: reasons(value.template_errors),
      };
    case "variables":
      return {
        ...about,
        kind: value.kind,
        variables: valueOf(value.variables),
      };
    case "stop":
      return { ...about, kind: value.kind, message: text(value.stop) };
    case "set_conversation_response":
      return {
        ...about,
        kind: value.kind,
        response: valueOf(value.conversation_response),
      };
    default:
      return { ...about, kind: "other", name: text(value.kind) ?? "" };
  }
}

function end(value: unknown): End {
  if (!mapping(value)) return unreadable();
  const at = text(value.at);
  if (value.how === "finished") return { how: "finished" };
  const rounds = inRounds(value.rounds);
  if (at !== undefined)
    switch (value.how) {
      case "stopped":
        return {
          how: "stopped",
          at,
          ...rounds,
          message: text(value.stop),
          why: maybeReason(value.why),
          response: valueOf(value.response),
        };
      case "error":
        return { how: "error", at, ...rounds, error: reason(value.error) };
      case "condition_failed":
        return { how: "condition_failed", at, ...rounds };
    }
  // Another end than these is of a newer Spook, and says as much.
  return { how: "cannot_tell", at, ...rounds, why: reason(value.why) };
}

function door(value: unknown): Door | undefined {
  return doors.find((one) => one === value);
}

function reached(value: Fact): DoorReached {
  return {
    at: text(value.step) ?? unreadable(),
    ...inRounds(value.rounds),
    action: text(value.action) ?? unreadable(),
    id: text(value.entity_id) ?? unreadable(),
    door: door(value.door),
    through: text(value.through),
    verdict: mapping(value.verdict)
      ? verdict(value.verdict)
      : { is: "unknown", why: notTold },
  };
}

function maybeReached(value: Fact): DoorMaybe {
  return {
    at: text(value.step) ?? unreadable(),
    action: text(value.action),
    id: text(value.entity_id),
    door: door(value.door),
    through: text(value.through),
    why: reason(value.why),
  };
}

function lookedAt(value: Fact): LookedAt[] {
  const at = text(value.step);
  if (at === undefined) return [];

  const clock = moment(value.clock);
  if (clock !== undefined)
    return [{ at, about: "clock", clock, really: moment(value.now) }];

  const id = text(value.entity_id);
  if (id === undefined) return [];
  const pretended = value.pretended === true;
  const ofNow = value.of_now === true;

  const attribute = text(value.attribute);
  if (attribute !== undefined)
    return [
      {
        at,
        about: "attribute",
        id,
        attribute,
        value: value.missing === true ? undefined : valueOf(value),
        really: value.now,
        pretended,
      },
    ];
  if (value.all_attributes === true)
    return [{ at, about: "all_attributes", id, pretended }];
  if (value.missing === true) return [{ at, about: "missing", id }];

  const since = moment(value.since);
  if (since !== undefined)
    return [{ at, about: "since", id, since, pretended, ofNow }];
  if (typeof value.value !== "string") return [];
  return [
    {
      at,
      about: "state",
      id,
      state: value.value,
      really: text(value.now),
      pretended,
      ofNow,
    },
  ];
}

function conditionsOf(value: unknown): Run["conditions"] {
  if (!mapping(value)) return undefined;
  if (value.skipped === true) return { says: "skipped" };
  return {
    says:
      value.result === true ? "yes" : value.result === false ? "no" : "unknown",
    checked: facts(value.checked).map(condition),
  };
}

// What opens or unlocks something is never left out in silence. So one that
// cannot be read is no answer at all.
function allOf(value: unknown): Fact[] {
  return Array.isArray(value) && value.every(mapping) ? value : unreadable();
}

function runOf(value: unknown): Run {
  if (!mapping(value)) return unreadable();
  const trigger = value.trigger;
  const assumed = mapping(value.assumed) ? value.assumed : {};
  return {
    steps: allOf(value.steps).map(step),
    end: end(value.end),
    changes:
      value.changes === "something" || value.changes === "nothing"
        ? value.changes
        : "unknown",
    unsure: reasons(value.unsure),
    notes: reasons(value.notes),
    doors: allOf(value.doors).map(reached),
    mayReach: allOf(value.may_reach).map(maybeReached),
    asksForTrigger: value.asks_for_trigger === true,
    conditions: conditionsOf(value.conditions),
    variables: valueOf(value.variables),
    trigger: mapping(trigger)
      ? {
          data: valueOf(trigger.data) ?? { known: "nothing", why: notTold },
          notGiven: texts(trigger.not_given),
        }
      : undefined,
    lookedAt: facts(value.looked_at).flatMap(lookedAt),
    assumed: {
      read: texts(assumed.read),
      notRead: texts(assumed.not_read),
      notFound: texts(assumed.not_found),
    },
    limits: texts(value.limits),
  };
}

function kindsOf(value: unknown): Differs[] {
  const given = texts(value);
  return differs.filter((one) => given.includes(one));
}

function difference(value: Fact): Difference {
  const saved = text(value.saved);
  const draft = text(value.draft);
  if (value.what === "conditions")
    return {
      what: "conditions",
      saved: maybe(value.saved) ?? null,
      draft: maybe(value.draft) ?? null,
    };
  if (value.what === "end") return { what: "end" };
  if (value.what === "only") {
    if (value.in === "saved" && saved)
      return { what: "only", in: "saved", path: saved };
    if (value.in === "draft" && draft)
      return { what: "only", in: "draft", path: draft };
  }
  if (saved && draft) {
    if (value.what === "branch" || value.what === "order")
      return { what: value.what, saved, draft };
    if (value.what === "step")
      return {
        what: "step",
        saved,
        draft,
        different: kindsOf(value.different),
      };
  }
  return { what: "other" };
}

function comparedOf(value: unknown): Compared | undefined {
  if (value === undefined) return undefined;
  if (!mapping(value)) return { how: "not_compared", why: notTold };
  if (value.problem !== undefined)
    return { how: "not_compared", why: reason(value.problem) };
  return {
    how:
      value.same === true
        ? "same"
        : value.same === false
          ? "different"
          : "unknown",
    identical: value.identical === true,
    differences: facts(value.differences).map(difference),
    notKnown: facts(value.not_known).flatMap((one) => {
      const saved = text(one.saved);
      const draft = text(one.draft);
      return saved && draft
        ? [{ saved, draft, different: kindsOf(one.different) }]
        : [];
    }),
    until: mapping(value.until)
      ? { saved: text(value.until.saved), draft: text(value.until.draft) }
      : undefined,
  };
}

function savedOf(value: unknown): Saved | undefined {
  if (!mapping(value)) return undefined;
  if (value.problem !== undefined)
    return { there: false, why: reason(value.problem) };
  return {
    there: true,
    revision: text(value.revision) ?? unreadable(),
    same: value.same === true,
    loaded: value.loaded === true,
  };
}

function loadedOf(value: unknown): Loaded | undefined {
  if (!mapping(value)) return undefined;
  return {
    revision: text(value.revision) ?? unreadable(),
    same: value.same === true,
  };
}

function named(value: unknown) {
  const entities = new Map<string, DoorName>();
  if (!mapping(value)) return entities;
  for (const [id, entity] of Object.entries(value)) {
    if (!validLinkId("entity", id) || !mapping(entity)) continue;
    entities.set(id, {
      name: text(entity.name) ?? id,
      state: text(entity.state),
      deviceClass: text(entity.device_class),
      unit: text(entity.unit),
      door: door(entity.door),
    });
  }
  return entities;
}

function triggerOf(value: Fact): Trigger[] {
  const path = text(value.path);
  if (path === undefined || typeof value.index !== "number") return [];
  return [
    {
      index: value.index,
      path,
      platform: text(value.platform),
      id: text(value.id),
      alias: text(value.alias),
      enabled: maybe(value.enabled),
      watches: texts(value.watches),
    },
  ];
}

// Null is what a script that does not say it gives.
function thereOf(value: unknown) {
  return mapping(value) && value.value !== null ? valueOf(value) : undefined;
}

function fieldOf(value: Fact): Field[] {
  const key = text(value.field);
  if (key === undefined) return [];
  return [
    {
      key,
      name: text(value.name),
      required: value.required === true,
      given: value.given === true,
      default: thereOf(value.default),
      selector: thereOf(value.selector),
    },
  ];
}

export function dryRunAnswer(value: unknown, kind: Kind): DryRunAnswer {
  if (!mapping(value) || value.kind !== kind) return unreadable();
  const common: Common = {
    kind,
    askedAt: moment(value.asked_at) ?? unreadable(),
    timeZone: text(value.time_zone) ?? unreadable(),
    key: text(value.key),
    id: text(value.entity_id),
    name: text(value.name),
    saved: savedOf(value.saved),
    loaded: loadedOf(value.loaded),
    entities: named(value.entities),
  };

  const asks = facts(value.not_loaded).flatMap((integration) => {
    const domain = text(integration.domain);
    if (domain === undefined) return [];
    return [
      {
        domain,
        name: text(integration.name) ?? domain,
        steps: texts(integration.steps),
        savedSteps: texts(integration.saved_steps),
      },
    ];
  });
  if (asks.length) return { ...common, told: "asks", integrations: asks };

  if (mapping(value.problem)) {
    const { path } = value.problem;
    return {
      ...common,
      told: "nothing",
      why: reason(value.problem),
      path: Array.isArray(path) ? (path as (string | number)[]) : undefined,
    };
  }

  return {
    ...common,
    told: "run",
    run: runOf(value.run),
    at: moment(value.at),
    savedRun:
      value.saved_run === undefined ? undefined : runOf(value.saved_run),
    compared: comparedOf(value.compared),
    triggers: facts(value.triggers).flatMap(triggerOf),
    fields: facts(value.fields).flatMap(fieldOf),
    blueprint: text(value.blueprint),
  };
}
