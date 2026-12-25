import { mapping, mappings } from "../../protocol/values.ts";
import {
  type Fact,
  moment,
  named,
  text,
  texts,
  unreadable,
} from "../why/facts.ts";
import {
  type Code,
  codes,
  type Common,
  type Compared,
  type Condition,
  type Difference,
  type Differs,
  differs,
  type Door,
  type DoorMaybe,
  type DoorName,
  type DoorReached,
  doors,
  type DryRunAnswer,
  type End,
  type Field,
  type Held,
  type Kind,
  type Loaded,
  type LookedAt,
  type Reason,
  repeats,
  type Run,
  type Saved,
  type ScriptRun,
  type Step,
  type StepBase,
  type Trigger,
  type Value,
  type Verdict,
  type Waiting,
} from "./facts.ts";

// Reads what the home answers. A part of it that is of a newer Spook, or that is
// not what it should be, becomes something that is not known. Where that would
// hide what happens, the whole answer cannot be read.

const notTold: Reason = { code: "not_told", facts: {} };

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
  const unknown = mappings(value.unknown).map(({ at, why }) => ({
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
        changes: mappings(value.changes).map(({ what, from, to }) => ({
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
    parts: mappings(value.parts).map(condition),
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
    ? { rounds: value }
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
  const checked = mappings(value.checked).map(condition);

  switch (value.kind) {
    case "call_service":
      return {
        ...about,
        kind: value.kind,
        action: text(value.call),
        data: valueOf(value.data),
        entities: mappings(value.entities).flatMap((entity) => {
          const id = text(entity.entity_id);
          return id ? [{ id, ...verdict(entity) }] : [];
        }),
        verdict: mapping(value.verdict) ? verdict(value.verdict) : undefined,
        ...(value.runs === undefined
          ? {}
          : { scripts: mappings(value.runs).flatMap(scriptRun) }),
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
    checked: mappings(value.checked).map(condition),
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
    lookedAt: mappings(value.looked_at).flatMap(lookedAt),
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
    differences: mappings(value.differences).map(difference),
    notKnown: mappings(value.not_known).flatMap((one) => {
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

function doorNames(value: unknown) {
  const raw = mapping(value) ? value : {};
  return new Map<string, DoorName>(
    Array.from(named(value), ([id, entity]) => [
      id,
      { ...entity, door: door((raw[id] as Fact).door) },
    ]),
  );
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
    entities: doorNames(value.entities),
  };

  const asks = mappings(value.not_loaded).flatMap((integration) => {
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
    triggers: mappings(value.triggers).flatMap(triggerOf),
    fields: mappings(value.fields).flatMap(fieldOf),
    blueprint: text(value.blueprint),
  };
}
