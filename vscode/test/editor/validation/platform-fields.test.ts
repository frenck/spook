import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import {
  configurationInputProblems,
  fieldProblems,
  inputProblems,
} from "../../../src/editor/validation/input-problems.ts";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";

const active = () => false;
const state = {
  type: "object",
  properties: { entity_id: {}, state: {}, to: {} },
  additionalProperties: false,
};
const schema = async (name: string) =>
  inputFields(name === "state" ? state : undefined);

test("check nested platform keys on edit and publish, keeping common row keys", async () => {
  const text = `actions:
  - wait_for_trigger:
      - platform: state
        alias: Door opened
        id: door
        enabled: true
        variables: {room: hall}
        entit_id: binary_sensor.door
        to: "on"
  - if:
      - or:
          - condition: state
            alias: Door still open
            enabled: true
            entity_id: binary_sensor.door
            bogus: "{{ value }}"
    then: []`;
  const issues = await inputProblems(text, schema, active);
  assert.deepEqual(await fieldProblems(text, schema, active), issues);
  assert.deepEqual(
    issues.map(({ code, start, end, replacements }) => [
      code,
      text.slice(start, end),
      replacements,
    ]),
    [
      ["trigger.field", "entit_id", ["entity_id"]],
      ["condition.field", "bogus", []],
    ],
  );
});

test("check modern options against each scope and leave value checks to editing", async () => {
  const text = `triggers:
  - trigger: custom.level
    target: {entity_id: sensor.level}
    options: {above: 11, below: 1}
conditions:
  - condition: custom.level
    options: {below: 5, above: 3}`;
  const lookup = async (_name: string, scope: string) =>
    inputFields({
      ...state,
      properties: {
        [scope === "trigger" ? "above" : "below"]: { maximum: 10 },
      },
    });
  const keys = await fieldProblems(text, lookup, active);
  assert.deepEqual(
    keys.map(({ start, end }) => text.slice(start, end)),
    ["below", "above"],
  );
  const issues = await inputProblems(text, lookup, active);
  assert.equal(text.slice(issues[0].start, issues[0].end), "11");
  assert.deepEqual(issues.slice(1), keys);
});

test("skip unknown platforms and open schemas", async () => {
  const text = `triggers: [{trigger: missing, bogus: true}]
conditions: [{condition: state, bogus: true}]`;
  const lookup = async (name: string) =>
    inputFields(
      name === "state" ? { ...state, additionalProperties: true } : undefined,
    );
  assert.deepEqual(await inputProblems(text, lookup, active), []);
  assert.deepEqual(await fieldProblems(text, lookup, active), []);
});

test("linked platform fixes use file offsets and preserve quotes", async () => {
  const text = `- triggers: [{trigger: state, bogus: true}]
- alias: Door
  conditions: [{condition: state, 'entit_id': binary_sensor.door}]`;
  const issues = await configurationInputProblems(
    sections(text, "automation"),
    schema,
    active,
    text.indexOf("entit_id"),
  );
  assert.equal(issues.length, 1);
  const [issue] = issues;
  assert.equal(text.slice(issue.start, issue.end), "'entit_id'");
  assert.deepEqual(issue.replacements, ["'entity_id'"]);
});

test("classic platforms can wrap options when the row has only base keys", async () => {
  const text = `triggers:
  - trigger: state
    note: Door
    options: {entit_id: binary_sensor.door}
conditions:
  - condition: state
    entity_id: binary_sensor.door
    options: {custom: true}`;
  const issues = await fieldProblems(text, schema, active);
  assert.deepEqual(
    issues.map(({ start, end }) => text.slice(start, end)),
    ["entit_id"],
  );
});
