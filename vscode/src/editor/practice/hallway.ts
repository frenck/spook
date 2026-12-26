import type { Address } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { render } from "../drafts/draft.ts";

// A home that exists only in here, for a person without one at hand. It has the
// shape of a real connection, so the marks, the hover and the recorded run need
// no code of their own. It is never the connected home: nothing lists it, and
// its name is not an address.
export const practiceScheme = "spook-practice";
export const practiceHome = "practice";

export const hallway = {
  domain: "automation",
  id: "automation.hallway_lighting",
  key: "hallway_lighting",
} as const;

const motion = "binary_sensor.hallway_motion";
const illuminance = "sensor.hallway_illuminance";
const light = "light.hallway";

// These never change. Nothing in here pretends to measure or switch something.
type State = { state: string; name(): string; unit?: string };
const states: Record<string, State> = {
  [motion]: { state: "on", name: () => t("Hallway motion") },
  [illuminance]: {
    state: "12",
    name: () => t("Hallway illuminance"),
    unit: "lx",
  },
  [light]: { state: "off", name: () => t("Hallway light") },
};

// Valid YAML that leaves you in the dark. The description travels with the
// automation, so the recorded run says that it is practice as well.
function configuration() {
  return {
    alias: t("Hallway lighting"),
    description: [
      t("Practice. This is not a real home, and nothing is saved."),
      t("The hallway is at 12 lx. The light has to come on below 20 lx."),
      t("It stays dark. Look at the mark beside the condition, and fix it."),
    ].join("\n"),
    triggers: [{ trigger: "state", entity_id: motion, to: "on" }],
    conditions: [
      { condition: "numeric_state", entity_id: illuminance, above: 20 },
    ],
    actions: [{ action: "light.turn_on", target: { entity_id: light } }],
  };
}

export const practiceText = () => render(configuration());

// Not listOf from a recorded run: what is missing has to stay in here, as
// something this home cannot decide.
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function number(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !Object.hasOwn(states, value)) return;
  const reading = Number(states[value].state);
  return Number.isFinite(reading) ? reading : undefined;
}

// Whether one entity meets the condition. No answer means that this home cannot
// know: a real one might say yes, no or that something is wrong.
function meets(condition: Record<string, unknown>, id: unknown) {
  if (typeof id !== "string" || !Object.hasOwn(states, id)) return;
  if (condition.condition === "state")
    return list(condition.state).includes(states[id].state);

  const reading = number(id);
  if (reading === undefined) return;
  let met = true;
  for (const bound of ["above", "below"]) {
    if (condition[bound] === undefined) continue;
    const limit = number(condition[bound]);
    if (limit === undefined) return;
    met &&= bound === "above" ? reading > limit : reading < limit;
  }
  return met;
}

const decidable = new Set([
  "condition",
  "entity_id",
  "state",
  "match",
  "above",
  "below",
]);

export function decide(condition: unknown): boolean | undefined {
  if (!mapping(condition)) return;
  const type = condition.condition;
  if (type !== "state" && type !== "numeric_state") return;
  // How long something has been that way, or an attribute, is not known here.
  if (Object.keys(condition).some((key) => !decidable.has(key))) return;
  // Another entity can hold the state to compare with.
  if (
    type === "state" &&
    list(condition.state).some(
      (state) => typeof state !== "string" || state.includes("."),
    )
  )
    return;

  const answers = list(condition.entity_id).map((id) => meets(condition, id));
  if (answers.includes(undefined)) return;
  return condition.match === "any"
    ? answers.includes(true)
    : !answers.includes(false);
}

// Made up, and always the same one: a run is found again by its exact times.
let recorded: ReturnType<typeof record> | undefined;

function record() {
  const start = new Date();
  start.setDate(start.getDate() - 1);
  start.setHours(21, 4, 11, 0);
  const at = (ms: number) => new Date(start.getTime() + ms).toISOString();

  const condition = "condition/0";
  const comparison = condition + "/entity_id/0";
  return {
    domain: hallway.domain,
    item_id: hallway.key,
    run_id: "practice",
    state: "stopped",
    script_execution: "failed_conditions",
    trigger: "state of " + motion,
    timestamp: { start: at(0), finish: at(3) },
    config: configuration(),
    trace: {
      "trigger/0": [
        {
          path: "trigger/0",
          timestamp: at(1),
          changed_variables: {
            trigger: {
              idx: "0",
              platform: "state",
              entity_id: motion,
              to_state: {
                attributes: { friendly_name: states[motion].name() },
              },
            },
          },
        },
      ],
      [condition]: [
        { path: condition, timestamp: at(2), result: { result: false } },
      ],
      [comparison]: [
        {
          path: comparison,
          timestamp: at(3),
          result: { result: false, state: 12, wanted_state_above: 20 },
        },
      ],
    },
  };
}

export const practiceRun = () => (recorded ??= record());

function answer(type: string, fields: Record<string, unknown>) {
  if (type === "trace/list") return [practiceRun()];
  if (type === "trace/get" && fields.run_id === practiceRun().run_id)
    return practiceRun();
  if (type === "spook/editor/linked_runs") return { limited: false, runs: [] };
  throw new Error("The practice home has no answer for " + type);
}

export const practiceRemote: Remote = {
  home: practiceHome,
  address: practiceHome as Address,
  get name() {
    return t("Practice hallway");
  },
  client: {
    homeassistant: "",
    result: {
      reason: null,
      version: "",
      protocol: 0,
      capabilities: ["linked.runs"],
    },
    async request<T>(type: string, fields: Record<string, unknown> = {}) {
      return answer(type, fields) as T;
    },
    async subscribe(type, fields, listener) {
      if (type === "subscribe_condition") {
        const result = decide(fields.condition);
        if (result !== undefined) listener({ result });
      }

      if (type === "subscribe_entities") {
        const known = list(fields.entity_ids).flatMap((id) => {
          if (typeof id !== "string" || !Object.hasOwn(states, id)) return [];
          const { state, name, unit } = states[id];
          const attributes = {
            friendly_name: name(),
            unit_of_measurement: unit,
          };
          return [[id, { s: state, a: attributes }] as const];
        });
        listener({ a: Object.fromEntries(known) });
      }
      return () => {};
    },
    close() {},
    drop() {},
  },
};
