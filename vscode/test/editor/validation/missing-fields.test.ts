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
const schema = async (_name: string, scope: string) =>
  inputFields({
    type: "object",
    properties: { entity_id: {}, value: {}, optional: {} },
    required: scope === "action" ? ["entity_id", "value"] : ["value"],
    additionalProperties: false,
  });

test("report missing nested inputs on their mapping keys on edit and publish", async () => {
  const text = `actions:
  - wait_for_trigger:
      - trigger: custom.level
        options: {}
  - if:
      - condition: custom.level
        options: {optional: true}
    then:
      - action: input_number.set_value
        data: {}`;
  const issues = await inputProblems(text, schema, active);
  assert.deepEqual(await fieldProblems(text, schema, active), issues);
  assert.deepEqual(
    issues.map(({ code, start, end }) => [code, text.slice(start, end)]),
    [
      ["trigger.required", "options"],
      ["condition.required", "options"],
      ["action.required", "data"],
    ],
  );
  for (const issue of issues) assert.match(issue.message, /\bvalue\b/);
});

test("anchor absent mappings to discriminator keys at linked file offsets", async () => {
  const text = `- alias: First
  actions: []
- alias: Second
  triggers: [{trigger: custom.level}]
  conditions: [{condition: custom.level}]
  actions: [{action: input_number.set_value}]`;
  const parts = sections(text, "automation");
  const issues = await configurationInputProblems(parts, schema, active);
  assert.deepEqual(
    issues.map(({ code, start, end }) => [code, text.slice(start, end)]),
    [
      ["trigger.required", "trigger"],
      ["condition.required", "condition"],
      ["action.required", "action"],
    ],
  );
  assert.deepEqual(
    await configurationInputProblems(
      parts,
      schema,
      active,
      text.indexOf("action:"),
    ),
    [issues[2]],
  );
});

test("skip templated data maps and accept entity_id in the action target", async () => {
  const text = `sequence:
  - action: input_number.set_value
    data: "{{ inputs }}"
  - action: input_number.set_value
    target: {entity_id: input_number.level}
    data: {value: 0}`;
  assert.deepEqual(await inputProblems(text, schema, active), []);
  assert.deepEqual(await fieldProblems(text, schema, active), []);
});

test("a typo in a closed schema only gets the unknown field warning", async () => {
  const text = "actions: [{action: input_number.set_value, data: {valeu: 1}}]";
  const issues = await inputProblems(text, schema, active);
  assert.deepEqual(
    issues.map((issue) => issue.code),
    ["action.field"],
  );
  assert.equal(text.slice(issues[0].start, issues[0].end), "valeu");
});
