import assert from "node:assert/strict";
import test from "node:test";

import type { DryRunQuestion } from "../../../src/editor/dry-run/facts.ts";
import {
  clockOf,
  fillIn,
  triggerKey,
  type Value,
  valuesOf,
} from "../../../src/editor/dry-run/values.ts";
import { known, type Raw, runAnswer } from "./told.ts";

function shown(
  run: Raw,
  more: Raw = {},
  changed = new Map<string, string>(),
  before: Value[] = [],
) {
  const answer = runAnswer(run, more);
  const values = valuesOf(answer, known(answer), changed, before);
  return {
    values,
    keys: values.map(({ key }) => key),
    one: (key: string) => {
      const value = values.find((one) => one.key === key);
      assert.ok(value, key);
      return value;
    },
    asks(typed: Record<string, string>) {
      const question: DryRunQuestion = { kind: "automation", config: {} };
      fillIn(question, values, new Map(Object.entries(typed)));
      const { kind: _, config: __, ...asked } = question;
      return asked;
    },
  };
}
const options = (value: Value) =>
  value.input?.as === "choice"
    ? value.input.options.map(({ value }) => value)
    : value.input?.as;
const looked = (...looked_at: Raw[]) => ({
  looked_at: looked_at.map((one) => ({ step: "action/0", ...one })),
});

test("a state is a choice where the states are known, and else a field with its unit", () => {
  const { one, keys, asks } = shown(
    looked(
      { entity_id: "light.hallway", value: "off" },
      { entity_id: "sensor.lux", value: "12" },
      { entity_id: "light.hallway", value: "off" },
    ),
  );
  assert.deepEqual(keys, [
    "state light.hallway",
    "state sensor.lux",
    "clock time",
    "clock date",
  ]);
  const light = one("state light.hallway");
  assert.equal(light.label, "Hallway light");
  assert.equal(light.really, "off");
  assert.deepEqual(
    new Set(options(light) as string[]),
    new Set(["on", "off", "unavailable", "unknown"]),
  );
  assert.deepEqual(one("state sensor.lux").input, { as: "text", unit: "lx" });

  assert.deepEqual(asks({}), {}, "what nobody changed is not in the question");
  assert.deepEqual(
    asks({ "state light.hallway": "on", "state sensor.lux": " 8,5 " }),
    {
      assume: {
        "light.hallway": { state: "on" },
        "sensor.lux": { state: "8.5" },
      },
    },
  );
});

test("three digits after a comma can be thousands, so they stay", () => {
  const { asks } = shown(looked({ entity_id: "sensor.lux", value: "12" }));
  assert.deepEqual(asks({ "state sensor.lux": "1,250" }), {
    assume: { "sensor.lux": { state: "1,250" } },
  });
});

test("an attribute goes next to a changed state, as what it is now", () => {
  const { one, asks } = shown(
    looked(
      { entity_id: "light.hallway", value: "off" },
      { entity_id: "light.hallway", attribute: "brightness", missing: true },
      { entity_id: "light.hallway", attribute: "effect", value: "12" },
      { entity_id: "light.hallway", attribute: "modes", value: ["a"] },
    ),
  );
  assert.match(
    one("attribute light.hallway brightness").notes.join(),
    /does not have this now/,
  );
  assert.equal(one("attribute light.hallway modes").input, undefined);
  assert.deepEqual(
    asks({
      "state light.hallway": "on",
      "attribute light.hallway brightness": "20",
      "attribute light.hallway effect": "13",
    }),
    {
      assume: {
        "light.hallway": {
          state: "on",
          // Text that looks like a number is still text.
          attributes: { brightness: 20, effect: "13" },
        },
      },
    },
  );
});

test("how bright a light is says how far it goes, as that is no percentage", () => {
  const { one } = shown(
    looked(
      { entity_id: "light.hallway", attribute: "brightness", value: 128 },
      { entity_id: "light.stairs", attribute: "brightness", missing: true },
      { entity_id: "sensor.lux", attribute: "brightness", value: 80 },
    ),
  );
  assert.deepEqual(one("attribute light.hallway brightness").notes, [
    "It goes from 0 to 255.",
  ]);
  assert.deepEqual(one("attribute light.stairs brightness").notes, [
    "It does not have this now.",
    "It goes from 0 to 255.",
  ]);
  assert.deepEqual(one("attribute sensor.lux brightness").notes, []);
});

test("what is pretended keeps the value it really has, also when it is not needed any more", () => {
  const first = shown(looked({ entity_id: "light.hallway", value: "off" }));
  const changed = new Map([["state light.hallway", "on"]]);
  const again = shown(
    looked({
      entity_id: "light.hallway",
      value: "on",
      pretended: true,
      now: "off",
    }),
    {},
    changed,
    first.values,
  );
  assert.equal(again.one("state light.hallway").really, "off");

  const without = shown({}, {}, changed, again.values);
  assert.match(
    without.one("state light.hallway").notes.join(),
    /did not need this one/,
  );
  assert.deepEqual(
    shown({}, {}, new Map(), again.values).keys,
    ["clock time", "clock date"],
    "and one nobody changed goes",
  );
});

test("what was filled in still counts when the real one became a list", () => {
  const key = "attribute sensor.weather forecast";
  const { one, asks } = shown(
    looked({
      entity_id: "sensor.weather",
      attribute: "forecast",
      value: 12,
      pretended: true,
      now: [{ temp: 8 }],
    }),
    {},
    new Map([[key, "12"]]),
  );
  assert.equal(one(key).input, undefined);
  assert.deepEqual(asks({ [key]: "12" }), {
    assume: { "sensor.weather": { attributes: { forecast: 12 } } },
  });
});

test("something that is not in the home is not the same as a value of nothing", () => {
  const { one } = shown(looked({ entity_id: "light.gone", missing: true }));
  const gone = one("missing light.gone");
  assert.equal(gone.input, undefined);
  assert.match(gone.notes.join(), /does not have this one/);
});

test("the time is one of the home, with or without a date", () => {
  const { one, asks } = shown({});
  assert.equal(one("clock time").really, "21:14");
  assert.equal(one("clock date").really, "2026-12-20");
  assert.equal(asks({ "clock time": "06:30" }).at, "2026-12-20T06:30:00");
  assert.equal(asks({ "clock date": "2026-12-24" }).at, "2026-12-24T21:14:00");
  assert.equal(
    asks({ "clock time": "06:30", "clock date": "2026-12-24" }).at,
    "2026-12-24T06:30:00",
  );
  // At midnight a clock can also say 24:00, which no field takes.
  assert.deepEqual(clockOf("Europe/Amsterdam", Date.UTC(2026, 11, 20, 23)), {
    date: "2026-12-21",
    time: "00:00",
  });
});

const triggers = [
  {
    index: 0,
    path: "trigger/0",
    platform: "state",
    watches: ["binary_sensor.motion"],
  },
  {
    index: 1,
    path: "trigger/1",
    platform: "sun",
    alias: "At dusk",
    watches: [],
  },
  {
    index: 2,
    path: "trigger/2",
    platform: "time",
    enabled: false,
    watches: [],
  },
];

test("which trigger is only asked when the answer depends on it", () => {
  assert.ok(!shown({}, { triggers }).keys.includes(triggerKey));

  const { one, asks } = shown({ asks_for_trigger: true }, { triggers });
  const choice = one(triggerKey);
  assert.deepEqual(
    choice.input?.as === "choice" &&
      choice.input.options.map(({ label }) => label),
    [
      "No trigger",
      "1. State trigger: Hallway motion",
      "2. At dusk",
      "3. Time trigger (disabled)",
    ],
  );
  assert.deepEqual(asks({ [triggerKey]: "1" }), { trigger: { index: 1 } });
});

test("the state a chosen trigger saw can be filled in, and nothing else of it", () => {
  const { keys, asks } = shown(
    {
      asks_for_trigger: false,
      trigger: { data: { value: {} }, not_given: ["to_state", "for"] },
    },
    { triggers },
    new Map([[triggerKey, "0"]]),
  );
  assert.ok(keys.includes("trigger 0 to_state"));
  assert.ok(!keys.some((key) => /for$/.test(key)));
  assert.deepEqual(asks({ [triggerKey]: "0", "trigger 0 to_state": "on" }), {
    trigger: { index: 0, data: { to_state: "on" } },
  });
});

test("the fields of a script are filled in as what they take", () => {
  const { one, asks } = shown(
    {},
    {
      kind: "script",
      fields: [
        {
          field: "level",
          name: "Level",
          required: true,
          given: false,
          default: { value: 20 },
          selector: { value: { number: {} } },
        },
        {
          field: "room",
          given: false,
          selector: { value: { text: {} } },
        },
        {
          field: "mood",
          given: false,
          selector: { value: { select: { options: ["calm", "busy"] } } },
        },
      ],
    },
  );
  assert.equal(one("field level").label, "Level");
  assert.match(one("field level").notes.join(" "), /required.*suggests 20/);
  assert.deepEqual(options(one("field mood")), ["", "calm", "busy"]);
  assert.deepEqual(
    asks({ "field level": "40", "field room": "12", "field mood": "calm" }),
    { variables: { level: 40, room: "12", mood: "calm" } },
  );
});
