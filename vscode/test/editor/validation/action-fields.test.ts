import test from "node:test";
import assert from "node:assert/strict";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";
import {
  configurationInputProblems,
  inputProblems,
  fieldProblems,
} from "../../../src/editor/validation/input-problems.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";

const active = () => false;
const light = {
  type: "object",
  properties: {
    brightness_pct: { type: "number", minimum: 0, maximum: 100 },
    rgb_color: { type: "array" },
  },
  additionalProperties: false,
  allOf: [{ not: { required: ["brightness_pct", "brightness"] } }],
};
const schema = async (_name: string, scope: string) =>
  inputFields(scope === "action" ? light : undefined);
const example = `alias: Hallway lighting
triggers:
  - trigger: state
    entity_id: input_boolean.hallway_motion
    to: "on"
conditions: []
actions:
  - action: light.turn_on
    target:
      entity_id: light.spook_test_hallway
    data:
      brightness_pct: 10
      zaphot: true
mode: single`;

test("flag only zaphot in the hallway automation, on edit and before publish", async () => {
  const issues = await inputProblems(example, schema, active);
  assert.deepEqual(issues, await fieldProblems(example, schema, active));
  assert.equal(issues.length, 1);
  const [issue] = issues;
  assert.equal(issue.code, "action.field");
  assert.equal(example.slice(issue.start, issue.end), "zaphot");
  assert.match(issue.message, /zaphot.*light.turn_on/);
  assert.deepEqual(issue.replacements, []);
  assert.deepEqual(
    await inputProblems(example, schema, active, undefined, false),
    [],
  );
});

test("check the key independently of the shape or contents of its value", async () => {
  for (const value of [
    "",
    "true",
    "null",
    "[1,2,3]",
    "{foo: 7}",
    "'{{ value }}'",
    "101",
  ]) {
    const text = `sequence: [{service: light.turn_on, data_template: {zaphot: ${value}}}]`;
    assert.equal((await inputProblems(text, schema, active)).length, 1, value);
  }
});

test("linked nested actions keep file coordinates, quotes and avoid duplicate suggestions", async () => {
  const text = `- alias: Hallway
  actions:
    - if: []
      then:
        - action: light.turn_on
          data:
            'brightnes_pct': "{{ level }}"
            rgb_colour: [10, 0, 0]
            rgb_color: [10, 0, 0]
`;
  const parts = sections(text, "automation");
  const issues = await configurationInputProblems(parts, schema, active);
  assert.deepEqual(
    issues.map(({ start, end, replacements }) => [
      text.slice(start, end),
      replacements,
    ]),
    [
      ["'brightnes_pct'", ["'brightness_pct'"]],
      ["rgb_colour", []],
    ],
  );
  assert.deepEqual(
    await configurationInputProblems(
      parts,
      schema,
      active,
      text.indexOf("brightnes_pct"),
    ),
    [issues[0]],
  );
});

test("skip open, unavailable or partial schemas and dynamic names", async () => {
  for (const definition of [
    undefined,
    { ...light, additionalProperties: true },
    { ...light, additionalProperties: undefined },
    { ...light, patternProperties: { "^z": {} } },
    { ...light, properties: { bad: null } },
  ]) {
    assert.deepEqual(
      await inputProblems(example, async () => inputFields(definition), active),
      [],
    );
  }
  for (const text of [
    example.replace("zaphot", "'{{ key }}'"),
    example.replace("light.turn_on", "'{{ which }}'"),
    example
      .replace("data:", "data: &shared")
      .replace("mode: single", "variables: *shared"),
  ]) {
    assert.deepEqual(await fieldProblems(text, schema, active), []);
  }
});

test("publish check ignores bounds and checks the trigger too", async () => {
  const text = example.replace("brightness_pct: 10", "brightness_pct: 101");
  const seen: string[] = [];
  const issues = await fieldProblems(
    text,
    async (name, scope) => {
      seen.push(scope + " " + name);
      return schema(name, scope);
    },
    active,
  );
  assert.deepEqual(seen, ["action light.turn_on", "trigger state"]);
  assert.equal(issues.length, 1);
  assert.equal((await inputProblems(text, schema, active)).length, 2);
});

test("flag only the later conflicting key in the same action", async () => {
  const yaml = `actions:
  - action: light.turn_on
    data: {brightness_pct: 10}
  - action: light.turn_on
    data: {brightness: 80}
  - action: light.turn_on
    data:
      brightness: 128
      brightness_pct: "{{ level }}"`;
  const lookup = async () =>
    inputFields({
      ...light,
      properties: { ...light.properties, brightness: {} },
    });
  const issues = await fieldProblems(yaml, lookup, active);
  assert.deepEqual(await inputProblems(yaml, lookup, active), issues);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "action.conflict");
  assert.equal(issues[0].start, yaml.lastIndexOf("brightness_pct"));
  assert.match(issues[0].message, /brightness_pct.*brightness/);
});

test("check fixed color lengths and avoid introducing conflicts with typo fixes", async () => {
  const yaml = `actions:
  - action: light.turn_on
    data:
      brightness: 128
      brightnes_pct: 10
      rgb_color: [1,2]
  - action: light.turn_on
    data: {rgb_color: "{{ color }}"}
  - action: light.turn_on
    data: {rgb_color: [1,2,3]}`;
  const lookup = async () =>
    inputFields({
      ...light,
      properties: {
        ...light.properties,
        brightness: {},
        rgb_color: { type: "array", minItems: 3, maxItems: 3 },
      },
    });
  const issues = await fieldProblems(yaml, lookup, active);
  assert.deepEqual(await inputProblems(yaml, lookup, active), issues);
  assert.deepEqual(
    issues.map((i) => [i.code, yaml.slice(i.start, i.end), i.replacements]),
    [
      ["action.field", "brightnes_pct", []],
      ["input.length", "rgb_color", []],
    ],
  );
  assert.match(issues[1].message, /3 items.*2/);
});
