import test from "node:test";
import assert from "node:assert/strict";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";
import {
  configurationInputProblems,
  inputProblems,
  unknownActionFields,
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
const schema = async () => inputFields(light);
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
  assert.deepEqual(issues, await unknownActionFields(example, schema, active));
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
    assert.deepEqual(await unknownActionFields(text, schema, active), []);
  }
});

test("publish check ignores bounds and never requests platform schemas", async () => {
  const text = example.replace("brightness_pct: 10", "brightness_pct: 101");
  const seen: string[] = [];
  const issues = await unknownActionFields(
    text,
    async (name, scope) => {
      seen.push(scope + " " + name);
      return schema();
    },
    active,
  );
  assert.deepEqual(seen, ["action light.turn_on"]);
  assert.equal(issues.length, 1);
  assert.equal((await inputProblems(text, schema, active)).length, 2);
});
