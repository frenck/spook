import assert from "node:assert/strict";
import test from "node:test";

import { configurationOutline } from "../../../src/editor/navigation/configuration-outline.ts";
import type { OutlineItem } from "../../../src/editor/navigation/outline-item.ts";

function check(items: OutlineItem[], start: number, end: number) {
  for (const item of items) {
    assert.ok(start <= item.start && item.end <= end, item.name);
    assert.ok(
      item.start <= item.selectionStart &&
        item.selectionStart < item.selectionEnd &&
        item.selectionEnd <= item.end,
      item.name,
    );
    check(item.children, item.start, item.end);
    start = item.end;
  }
}

test("package and root groups retain script IDs and exact alias and action offsets", () => {
  const text = `homeassistant:
  name: Hidden
  packages:
    lighting:
      script:
        evening:
          alias: Night 🌙
          sequence:
            - action: light.turn_off
automation kitchen:
  - alias: Arrival
    triggers:
      - trigger: state
        entity_id: binary_sensor.door
script: !include scripts.yaml
`.replaceAll("\n", "\r\n");
  const items = configurationOutline(text, undefined);
  check(items, 0, text.length);
  assert.deepEqual(
    items.map((i) => i.name),
    ["homeassistant", "automation kitchen", "script"],
  );
  const script = items[0].children[0].children[0].children[0].children[0];
  assert.equal(script.detail, "evening");
  assert.equal(
    text.slice(script.selectionStart, script.selectionEnd),
    "Night 🌙",
  );
  assert.ok(text.slice(script.start, script.end).startsWith("evening:"));
  const action = script.children[0].children[0];
  assert.equal(
    text.slice(action.selectionStart, action.selectionEnd),
    "light.turn_off",
  );
  assert.equal(
    items[1].children[0].children[0].children[0].detail,
    "binary_sensor.door",
  );
  assert.deepEqual(items[2].children, []);
});

test("show included scripts by key and distinguish a standalone script blueprint", () => {
  const text = `evening:
  sequence: []
welcome: !include welcome.yaml
`;
  const items = configurationOutline(text, "script");
  check(items, 0, text.length);
  assert.deepEqual(
    items.map((i) => i.name),
    ["evening", "welcome"],
  );
  assert.equal(
    configurationOutline(
      "blueprint:\n  name: Lighting\n  domain: script\nsequence: []",
      "script",
    )[0].name,
    "Lighting",
  );
});

test("avoid reference names and unrelated data values in automation labels", () => {
  const text = `- alias: !secret private_alias
  triggers:
    - trigger: state
      entity_id: !input private_sensor
  actions:
    - action: !secret private_action
      data:
        message: private_message
- alias: Kitchen
  actions: [
`;
  const items = configurationOutline(text, "automation");
  check(items, 0, text.length);
  assert.deepEqual(
    items.map((i) => i.name),
    ["Automation 1", "Kitchen"],
  );
  assert.doesNotMatch(JSON.stringify(items), /private_/);
});

test("script fields stay in source order inside linked scripts and packages", () => {
  const text = `script:
  evening:
    sequence: []
    fields:
      room:
        default: !secret private_room
        selector: {area: {}}
`;
  const items = configurationOutline(text, undefined);
  check(items, 0, text.length);
  const groups = items[0].children[0].children;
  assert.deepEqual(
    groups.map((item) => item.name),
    ["Sequence", "Fields"],
  );
  const [field] = groups[1].children;
  assert.equal(field.name, "room");
  assert.deepEqual(
    field.children.map((item) =>
      text.slice(item.selectionStart, item.selectionEnd),
    ),
    ["default", "selector"],
  );
  assert.doesNotMatch(JSON.stringify(items), /private_room/);
  const [script] = configurationOutline(
    "fields: {room: {required: true}}\nsequence: []",
    "script",
  );
  assert.equal(script.children[0].children[0].name, "room");
});
