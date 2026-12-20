import assert from "node:assert/strict";
import test from "node:test";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import {
  configurationInputProblems,
  inputProblems,
} from "../../../src/editor/validation/input-problems.ts";

const fields = new Map([
  ["brightness_pct", { required: false, minimum: 0, maximum: 100 }],
]);
const active = () => false;

test("check nested calls once per action and highlight only the literal", async () => {
  const text = `alias: 👻
actions:
  - choose:
      - sequence:
          - action: light.turn_on
            data:
              brightness_pct: 101 # out of range
    default:
      - repeat:
          sequence:
            - service: light.turn_on
              data: {brightness_pct: -0.5}
  - action: light.turn_on
    data: {brightness_pct: 100, unknown: 101}`;
  const requests: string[] = [];
  const problems = await inputProblems(
    text,
    async (id) => {
      requests.push(id);
      return fields;
    },
    active,
  );
  assert.deepEqual(requests, ["light.turn_on"]);
  assert.deepEqual(
    problems.map(({ start, end }) => text.slice(start, end)),
    ["101", "-0.5"],
  );
  assert.match(problems[0].message, /brightness_pct.*0.*100/);
});

test("value checks ignore invalid drafts, dynamic values, non-action mappings and blueprints", async () => {
  const step = "{action: light.turn_on, data: {brightness_pct: 101}}";
  let requests = 0;
  for (const text of [
    `sequence: [${step}`,
    `variables: ${step}`,
    `sequence: {action: custom.call, data: {sequence: ${step}}}`,
    `use_blueprint: {}\nactions: ${step}`,
    `sequence: ${step.replace("light.turn_on", "'{{ action }}'")}`,
    ...["'101'", "'{{ 101 }}'", ".nan"].map(
      (value) => `action: ${step.replace("101", value)}`,
    ),
  ]) {
    assert.deepEqual(
      await inputProblems(
        text,
        async () => {
          requests++;
          return fields;
        },
        active,
        undefined,
        false,
      ),
      [],
    );
  }
  assert.equal(requests, 0);
});

function script(count: number) {
  return (
    "sequence:\n" +
    Array.from(
      { length: count },
      (_, i) =>
        `  - action: custom.action_${i}\n    data: {brightness_pct: 200}`,
    ).join("\n")
  );
}

test("bound background requests and isolate unavailable schemas", async () => {
  let requests = 0;
  const problems = await inputProblems(
    script(50),
    async () => {
      if (++requests === 1) throw Error("offline");
      return fields;
    },
    active,
  );
  assert.equal(requests, 16);
  assert.equal(problems.length, 15);
});

test("discard stale results and stop scheduling lookups after cancellation", async () => {
  let requests = 0;
  const problems = await inputProblems(
    script(50),
    async () => {
      requests++;
      return fields;
    },
    () => requests > 0,
  );
  assert.deepEqual(problems, []);
  assert.ok(requests > 0 && requests < 16);
});

test("apply position-specific bounds to color channels and skip templates", async () => {
  const schema = inputFields({
    properties: {
      hs_color: {
        type: "array",
        prefixItems: [
          { minimum: 0, maximum: 360 },
          { minimum: 0, maximum: 100 },
        ],
      },
    },
  });
  const text = `sequence:
  - action: light.turn_on
    data: {hs_color: [240, 150]}
  - action: light.turn_on
    data: {hs_color: [350, "{{ saturation }}"]}`;
  const issues = await inputProblems(text, async () => schema, active);
  assert.deepEqual(
    issues.map(({ start, end }) => text.slice(start, end)),
    ["150"],
  );
});

test("separate trigger, condition and action schemas even for identical names", async () => {
  const text = `triggers:
  - trigger: custom.level
    options: {level: 31}
conditions:
  - condition: or
    conditions:
      - condition: custom.level
        options: {level: 11}
actions:
  - action: custom.level
    data: {level: 20}
  - if:
      - condition: custom.level
        options: {level: "{{ variable }}"}
    then: []`;
  const limits = { action: 20, trigger: 30, condition: 10 };
  const issues = await inputProblems(
    text,
    async (name, scope) => {
      assert.equal(name, "custom.level");
      return new Map([["level", { required: true, maximum: limits[scope] }]]);
    },
    active,
  );
  assert.deepEqual(
    issues.map(({ start, end }) => text.slice(start, end)),
    ["31", "11"],
  );
});

test("repair only the numeric literal, respecting integer bounds and cursor position", async () => {
  const schema = inputFields({
    properties: {
      level: { type: "integer", minimum: 0.3, maximum: 10.7 },
      speed: { maximum: 2, multipleOf: 3 },
    },
  });
  const text = "sequence: [{action: test.run, data: {level: 11, speed: 5}}]";
  const problems = await inputProblems(text, async () => schema, active);
  assert.deepEqual(
    problems.map((p) => p.replacements),
    [["10"], []],
  );
  assert.deepEqual(
    await inputProblems(text, async () => schema, active, text.indexOf("11")),
    problems.slice(0, 1),
  );
});

test("offer quoted and bare enum repairs across triggers, conditions and actions", async () => {
  const schema = inputFields({
    properties: { mode: { enum: ["off", "slow", "fast"] } },
  });
  const text = `triggers:
  - trigger: custom.test
    options: {mode: 'slwo'}
conditions:
  - condition: custom.test
    options: {mode: offe}
actions:
  - action: test.run
    data: {mode: "fas"}`;
  const issues = await inputProblems(text, async () => schema, active);
  assert.deepEqual(
    issues.map((p) => p.replacements),
    [["'slow'"], ['"off"'], ['"fast"']],
  );
});

test("never guess enum corrections for templates, coercions, unknown branches or unrelated strings", async () => {
  const text = `sequence:
  - action: test.call
    data: {mode: slwo, mix: slwo, flag: "true", same: SLOW, other: unavailable, dynamic: "{{ speed }}"}`;
  const schema = inputFields({
    properties: {
      mode: { anyOf: [{ enum: ["slow"] }, {}] },
      mix: { enum: ["slow", false] },
      flag: { enum: ["trues"] },
      same: { enum: ["slow"] },
      other: { enum: ["slow"] },
      dynamic: { enum: ["speed"] },
    },
  });
  assert.deepEqual(await inputProblems(text, async () => schema, active), []);
});

test("do not offer a boundary from a different branch or rewrite shared aliases", async () => {
  const fields = inputFields({
    properties: { level: { oneOf: [{ maximum: 3 }, { maximum: 5 }] } },
  });
  const text = "sequence: [{action: test.run, data: {level: 9}}]";
  const problems = await inputProblems(text, async () => fields, active);
  assert.deepEqual(problems[0].replacements, []);
  assert.deepEqual(
    await inputProblems(
      "variables: {n: &level 9}\n" + text.replace("9", "*level"),
      async () => fields,
      active,
    ),
    [],
  );
});

test("linked packages share schemas and preserve absolute cursor and quoted edit ranges", async () => {
  const text = `automation:
  - alias: 👻
    triggers:
      - trigger: custom.level
        options: {mode: 'slwo'}
    actions:
      - action: custom.level
        data: {mode: "slwo"}
script:
  evening:
    sequence:
      - action: custom.level
        data: {mode: slwo}
`.replaceAll("\n", "\r\n");
  const parts = sections(text, undefined);
  const calls: string[] = [];
  const schema = async (name: string, scope: string) => {
    calls.push(scope + " " + name);
    return inputFields({ properties: { mode: { enum: ["slow"] } } });
  };
  const issues = await configurationInputProblems(parts, schema, active);
  assert.deepEqual(calls.sort(), [
    "action custom.level",
    "trigger custom.level",
  ]);
  assert.deepEqual(
    issues.map(({ start, end, replacements }) => [
      text.slice(start, end),
      ...replacements,
    ]),
    [
      ["'slwo'", "'slow'"],
      ['"slwo"', '"slow"'],
      ["slwo", "slow"],
    ],
  );
  assert.deepEqual(
    await configurationInputProblems(
      parts,
      schema,
      active,
      text.lastIndexOf("slwo"),
    ),
    issues.slice(-1),
  );
});

test("configuration checks ignore placeholders, templates and shared mappings", async () => {
  const text = `- actions:
    - action: !secret private.call
      data: {brightness_pct: 102}
    - action: light.turn_on
      data:
        brightness_pct: !input 103
    - action: light.turn_on
      data: {brightness_pct: !env_var MODE}
    - action: light.turn_on
      data: {brightness_pct: "{{ level }}"}
    - action: light.turn_on
      data: {brightness_pct: 104}
- actions:
    - action: light.turn_on
      data: &shared {brightness_pct: 105}
- actions:
    - action: light.turn_on
      data: *shared
`;
  const requests: string[] = [];
  const issues = await configurationInputProblems(
    sections(text, "automation"),
    async (name) => {
      requests.push(name);
      return fields;
    },
    active,
  );
  assert.deepEqual(requests, ["light.turn_on"]);
  assert.deepEqual(
    issues.map(({ start, end }) => text.slice(start, end)),
    ["104"],
  );
});

test("one request budget covers all scripts, with targeted lookups beyond the cap", async () => {
  const text = Array.from(
    { length: 24 },
    (_, i) => `item_${i}:
  sequence:
    - action: custom.action_${i}
      data: {brightness_pct: 201}`,
  ).join("\n");
  const parts = sections(text, "script");
  let requests = 0;
  const schema = async () => {
    requests++;
    return fields;
  };
  assert.equal(
    (await configurationInputProblems(parts, schema, active)).length,
    16,
  );
  assert.equal(requests, 16);
  const last = text.lastIndexOf("201");
  assert.equal(
    (await configurationInputProblems(parts, schema, active, last))[0].start,
    last,
  );
  assert.equal(requests, 17);
});

test("field typo fixes quote YAML keywords and keep existing quotes", async () => {
  const fields = inputFields({
    type: "object",
    additionalProperties: false,
    properties: { OFF: {}, "color.temp": {} },
  });
  for (const [source, replacement] of [
    ["OFFF", '"OFF"'],
    ["'OFFF'", "'OFF'"],
    ["color.tempp", "color.temp"],
  ]) {
    const text =
      "sequence:\n  - action: demo.set\n    data:\n      " + source + ": 1";
    const problems = await inputProblems(text, async () => fields, active);
    assert.deepEqual(
      problems.map((p) => [text.slice(p.start, p.end), ...p.replacements]),
      [[source, replacement]],
    );
  }
});
