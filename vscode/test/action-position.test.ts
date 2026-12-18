import assert from "node:assert/strict";
import test from "node:test";
import { completionPosition } from "../src/automations/action-position.ts";

function complete(draft: string) {
  const text = draft.replace("|", "");
  const span = completionPosition(text, draft.indexOf("|"));
  if (span)
    return text.slice(0, span.start) + "spook.boo" + text.slice(span.end);
}

test("replace the full action ID and keep quotes, comments and line endings", () => {
  for (const value of ["|", "'|'", '"spook.|boo"', "sp|ook.boo", "spook.|"]) {
    const draft = `actions:\r\n  - action: ${value} # step\r\n`;
    assert.equal(
      complete(draft),
      draft.replace(/[a-z_.]*\|[a-z_.]*/, "spook.boo"),
    );
  }
});

test("legacy and nested action sequences", () => {
  for (const section of [
    "action:\n  service: |",
    "actions:\n  - choose:\n      - sequence:\n          - action: |",
    "actions:\n  - repeat:\n      sequence:\n        - service: |",
    "actions:\n  - parallel:\n      - sequence:\n          - action: |",
    "actions:\n  - then:\n      - action: |",
  ])
    assert.equal(complete(section), section.replace("|", "spook.boo"));
});

test("skip lookalike keys outside action steps", () => {
  for (const section of [
    "triggers:\n  - action: |",
    "actions:\n  - data:\n      action: |",
    "actions:\n  - variables:\n      service: |",
    "actions:\n  - action: light.on # |",
    "actions:\n  - action: '{{ | }}'",
    "actions:\n  - data:\n      message: >\n        action: |",
  ])
    assert.equal(complete(section), undefined);
});

function inspect(draft: string) {
  const text = draft.replace("|", "");
  const position = completionPosition(text, draft.indexOf("|"));
  if (!position) return;
  const { start, end, ...context } = position;
  return { ...context, replaced: text.slice(start, end) };
}

const action = "light.turn_on";
const step = `actions:
  - then:
      - action: ${action}
        data:
          brightness: 128
          `;

test("suggest only missing fields, replacing a whole key without its value", () => {
  for (const [draft, replaced] of [
    ["|", ""],
    ["co|", "co"],
    ["co|lor_name:   red", "color_name:   "],
  ]) {
    assert.deepEqual(inspect(step + draft), {
      kind: "field",
      action,
      existing: ["brightness"],
      replaced,
    });
  }
});

test("data values use the field selector, including block lists", () => {
  for (const draft of [
    "color_name: 're|d'",
    'color_name: "re|d"',
    "color_name:\n            - re|d",
  ]) {
    assert.deepEqual(inspect(step + draft), {
      kind: "option",
      action,
      field: "color_name",
      replaced: "red",
    });
  }
});

test("identify state references and preserve action scope for targets", () => {
  for (const draft of [
    "trigger:\n  platform: state\n  entity_id: light.|",
    "conditions:\n  - condition: numeric_state\n    entity_id:\n      - light.|",
    "actions:\n  - condition: state\n    entity_id: light.|",
  ])
    assert.deepEqual(inspect(draft), { kind: "entity", replaced: "light." });
  for (const draft of [
    step + "entity_id: |",
    "actions:\n  - action: light.turn_on\n    target:\n      entity_id:\n        - |",
  ])
    assert.deepEqual(inspect(draft), { kind: "entity", action, replaced: "" });
});

test("avoid unrelated mappings, comments and embedded templates", () => {
  for (const draft of [
    step + "nested:\n            entity_id: |",
    step + "message: >\n            action: |",
    step + "color_name: '{{ | }}'",
    step + "# |",
    "actions:\n  - action: light.turn_on\n    variables:\n      entity_id: |",
    "triggers:\n  - trigger: event\n    entity_id: |",
  ])
    assert.equal(inspect(draft), undefined);
});
