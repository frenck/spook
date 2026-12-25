import assert from "node:assert/strict";
import test from "node:test";

import {
  configurationInputProblems,
  fieldProblems,
  inputProblems,
} from "../../../src/editor/validation/input-problems.ts";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";

const active = () => false;
const schema = async () =>
  inputFields({
    type: "object",
    properties: { brightness_pct: { type: "number", maximum: 100 } },
    additionalProperties: false,
  });

const dashboard = `views:
  - type: sections
    sections:
      - type: grid
        cards:
          - type: vertical-stack
            cards:
              - type: button
                tap_action:
                  action: perform-action
                  perform_action: light.turn_on
                  target: {entity_id: light.hall}
                  data: {brightness_pct: 10, extra_tap: true}
                hold_action:
                  action: call-service
                  service: light.turn_on
                  service_data: {'brightnes_pct': 20}
                double_tap_action:
                  action: perform-action
                  perform_action: light.turn_on
                  data: {extra_double: 30}
    badges:
      - type: entity
        entity: light.hall
        tap_action:
          action: perform-action
          perform_action: light.turn_on
          data: {extra_badge: true}`;

test("check nested card gestures and badges on edit and before publish", async () => {
  const issues = await inputProblems(dashboard, schema, active);
  assert.deepEqual(await fieldProblems(dashboard, schema, active), issues);
  for (const issue of issues) assert.match(issue.message, /light\.turn_on/);
  assert.deepEqual(
    issues.map(({ code, start, end }) => [code, dashboard.slice(start, end)]),
    [
      ["action.field", "extra_tap"],
      ["action.field", "'brightnes_pct'"],
      ["action.field", "extra_double"],
      ["action.field", "extra_badge"],
    ],
  );
});

test("linked dashboard fixes preserve file offsets and quotes", async () => {
  const prefix = "# Hall lights\r\n";
  const file = prefix + dashboard;
  const issues = await configurationInputProblems(
    [
      {
        kind: "dashboard",
        start: prefix.length,
        end: file.length,
        text: dashboard,
      },
    ],
    schema,
    active,
    file.indexOf("brightnes_pct"),
  );
  assert.equal(issues.length, 1);
  const [issue] = issues;
  assert.equal(file.slice(issue.start, issue.end), "'brightnes_pct'");
  assert.deepEqual(issue.replacements, ["'brightness_pct'"]);
});

test("skip custom, ambiguous and dynamic dashboard actions", async () => {
  const card = `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: light.turn_on
          data: {extra: true}`;
  assert.equal((await fieldProblems(card, schema, active)).length, 1);
  for (const text of [
    card.replace("button", "custom:button-card"),
    card.replace("perform-action", "navigate"),
    card.replace(
      "perform_action:",
      "service: light.turn_off\n          perform_action:",
    ),
    card.replace("data:", "service_data: {}\n          data:"),
    card.replace("light.turn_on", "'{{ which }}'"),
    card.replace("extra", "'{{ key }}'"),
    card.replace("{extra: true}", "'{{ payload }}'"),
  ]) {
    assert.deepEqual(await inputProblems(text, schema, active), [], text);
    assert.deepEqual(await fieldProblems(text, schema, active), [], text);
  }
});
