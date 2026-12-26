import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { platformRows } from "../../../src/editor/automations/automation-rows.ts";
import {
  automationPosition,
  platformPosition,
} from "../../../src/editor/completion/platform-position.ts";

function inspect(draft: string) {
  const text = draft.replace("⌖", "");
  const result = platformPosition(text, draft.indexOf("⌖"));
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, replaced: text.slice(start, end) };
}

test("complete platform IDs in current and legacy triggers and nested trigger lists", () => {
  for (const draft of [
    "triggers:\n  - trigger: 'light.⌖on' # note",
    "trigger:\n  platform: light.⌖on",
    "sequence:\n  - wait_for_trigger:\n      - trigger: light.⌖on",
    "triggers:\n  - triggers:\n      - trigger: light.⌖on",
  ]) {
    const result = inspect(draft);
    assert.equal(result?.scope, "trigger", draft);
    assert.equal(result?.kind, "platform");
    assert.equal(result?.platform, "");
    assert.equal(result?.replaced, "light.on");
  }
});

test("nested conditions and action slots use the corresponding platform", () => {
  for (const area of [
    "condition:\n  - ",
    "conditions:\n  - condition: and\n    conditions:\n      - ",
    "conditions:\n  - or:\n      - not:\n          - ",
    "sequence:\n  - ",
    "action:\n  - if:\n      - ",
    "actions:\n  - choose:\n      - conditions:\n          - ",
    "actions:\n  - repeat:\n      while:\n        - ",
    "sequence:\n  - repeat:\n      until:\n        - ",
  ]) {
    const result = inspect(area + "condition: ⌖");
    assert.equal(result?.scope, "condition", area);
    assert.equal(result?.kind, "platform");
  }
});

test("complete sibling keys and scalar lists, keeping the platform and selected entities", () => {
  const row =
    "conditions:\n  - condition: state\n    entity_id: [light.a, light.b, '{{ dynamic }}']\n    ";
  assert.deepEqual(inspect(row + "st⌖ate:  off"), {
    kind: "field",
    scope: "condition",
    platform: "state",
    existing: ["condition", "entity_id"],
    replaced: "state:  ",
  });
  assert.deepEqual(inspect(row + "state: 'o⌖ff'"), {
    kind: "option",
    scope: "condition",
    platform: "state",
    existing: ["condition", "entity_id", "state"],
    field: "state",
    entityIds: ["light.a", "light.b"],
    replaced: "off",
  });
  const step =
    "triggers:\n  - trigger: state\n    entity_id:\n      - light.⌖a";
  assert.deepEqual(inspect(step), {
    kind: "option",
    scope: "trigger",
    platform: "state",
    field: "entity_id",
    existing: ["trigger", "entity_id"],
    replaced: "light.a",
  });
});

test("scope options and targets separately from outer trigger fields", () => {
  const row =
    "triggers:\n  - trigger: light.turned_on\n    target:\n      entity_id: light.room\n    options:\n      ";
  assert.deepEqual(inspect(row + "duration: 1\n      ⌖"), {
    scope: "trigger",
    platform: "light.turned_on",
    kind: "field",
    section: "options",
    existing: ["duration"],
    replaced: "",
  });
  assert.deepEqual(inspect(row + "level: ⌖"), {
    scope: "trigger",
    platform: "light.turned_on",
    kind: "option",
    field: "level",
    section: "options",
    existing: ["level"],
    entityIds: ["light.room"],
    replaced: "",
  });
  assert.equal(
    inspect(row.replace("light.room", "light.⌖"))?.section,
    "target",
  );
});

test("platform traversal skips lookalikes and dynamic platform names", () => {
  for (const draft of [
    "variables:\n  - condition: ⌖",
    "sequence:\n  - variables:\n      trigger: ⌖",
    "actions:\n  - action: test.go\n    data:\n      condition: ⌖",
    "triggers:\n  - trigger: event\n    event_data:\n      entity_id: ⌖",
    "use_blueprint: {}\ntriggers:\n  - trigger: ⌖",
    "conditions:\n  - condition: '{{ helper }}'\n    field: ⌖",
    "conditions:\n  - condition: template\n    value_template: >\n      condition: ⌖",
    "conditions:\n  - condition: state # ⌖",
  ])
    assert.equal(inspect(draft), undefined, draft);
  const root = parseDocument(`triggers:
  - trigger: event
    event_data: {trigger: state}
actions:
  - if: {condition: state}
    then:
      - wait_for_trigger: {platform: time}
  - action: test.call
    data: {conditions: [{condition: and}]}`).contents;
  assert.ok(isMap(root));
  assert.deepEqual(
    [...platformRows(root)].map((entry) => entry.platform),
    ["event", "state", "time"],
  );
});

test("combined lookup prioritizes platform values and falls back to action data", () => {
  const yaml =
    "conditions:\n  - condition: state\n    entity_id: light.room\nactions:\n  - action: light.turn_on";
  const value = automationPosition(yaml, yaml.indexOf("light.room"));
  assert.ok(value && "scope" in value && value.scope === "condition");
  assert.equal(
    automationPosition(yaml, yaml.indexOf("light.turn_on"))?.kind,
    "action",
  );
});
