import assert from "node:assert/strict";
import test from "node:test";

import { evidenceRanges } from "../../../../src/editor/explore/xray/evidence.ts";

const hub = "a".repeat(32);
const other = "b".repeat(32);

function marked(text: string, ranges: { start: number; end: number }[]) {
  return ranges.map(({ start, end }) => text.slice(start, end));
}

function offsets(text: string, needle: string) {
  return Array.from(text.matchAll(new RegExp(needle.replace(".", "\\."), "g")))
    .map(({ index }) => index)
    .filter((index) => !/[a-z0-9_.]/.test(text[index + needle.length] ?? ""));
}

test("mark entity targets, triggers and literal Jinja reads in an automation", () => {
  const text = `alias: Hall
triggers:
  - trigger: state
    entity_id: light.hall
conditions:
  - condition: template
    value_template: "{{ is_state('light.hall', 'on') }}"
actions:
  - action: light.turn_on
    target:
      entity_id: ['light.hall', light.kitchen]
    data:
      message: light.hall
  - action: notify.notify # light.hall
    data:
      message: "{{ states('light.hall_extra') }}"`;
  const ranges = evidenceRanges("automation", text, {
    kind: "entity",
    id: "light.hall",
  });
  assert.deepEqual(marked(text, ranges), [
    "light.hall",
    "light.hall",
    "light.hall",
  ]);
  const message = text.indexOf("message: light.hall") + "message: ".length;
  const comment = text.indexOf("# light.hall") + 2;
  for (const { start } of ranges) {
    assert.notEqual(start, message);
    assert.notEqual(start, comment);
  }
  assert.deepEqual(
    ranges.map(({ start }) => start),
    offsets(text, "light.hall").filter(
      (index) => index !== message && index !== comment,
    ),
  );
});

test("mark direct script calls but not service names that look like entities", () => {
  const text = `sequence:
  - action: script.welcome
  - action: script.turn_on
    target:
      entity_id: script.welcome`;
  assert.deepEqual(
    evidenceRanges("script", text, { kind: "entity", id: "script.welcome" }),
    offsets(text, "script.welcome").map((start) => ({
      start,
      end: start + "script.welcome".length,
    })),
  );
  assert.deepEqual(
    evidenceRanges("script", text, { kind: "entity", id: "script.turn_on" }),
    [],
  );
});

test("a call by key is evidence for the script that has the key", () => {
  const text = `sequence:
  - action: script.wake
  - action: script.morning
  - action: script.turn_on
    target:
      entity_id: script.morning`;
  const read = (id: string, action?: string | null) =>
    marked(
      text,
      evidenceRanges("script", text, { kind: "entity", id }, action),
    );
  assert.deepEqual(read("script.morning", "script.wake"), [
    "script.wake",
    "script.morning",
  ]);
  assert.deepEqual(read("script.morning", null), ["script.morning"]);
  assert.deepEqual(read("script.wake", "script.night"), []);
});

test("mark device IDs in device triggers, actions and targets only", () => {
  const text = `triggers:
  - trigger: device
    domain: zha
    type: remote_button_short_press
    device_id: ${hub}
actions:
  - domain: light
    type: turn_on
    device_id: "${hub}"
    entity_id: light.hall
  - action: light.turn_on
    target:
      device_id: [${hub}, ${other}]
    data:
      note: ${hub}
  - action: notify.notify
    data:
      message: "{{ device_attr('${hub}', 'name') }}"`;
  const ranges = evidenceRanges("automation", text, {
    kind: "device",
    id: hub,
  });
  assert.equal(ranges.length, 3);
  assert.deepEqual(marked(text, ranges), [hub, hub, hub]);
  const note = text.indexOf("note: " + hub) + "note: ".length;
  assert.ok(ranges.every(({ start }) => start !== note));
  assert.deepEqual(
    evidenceRanges("automation", text, { kind: "entity", id: hub }),
    [],
  );
});

test("mark entities on supported dashboard cards and skip custom cards", () => {
  const text = `views:
  - cards:
      - type: entities
        entities:
          - light.hall
          - entity: light.hall
      - type: markdown
        content: "{{ states('light.hall') }}"
      - type: custom:fancy-card
        entity: light.hall
      - type: button
        entity: switch.fan
        tap_action:
          action: more-info
          entity: light.hall`;
  const ranges = evidenceRanges("dashboard", text, {
    kind: "entity",
    id: "light.hall",
  });
  const custom = text.indexOf("entity: light.hall", text.indexOf("custom:"));
  assert.deepEqual(marked(text, ranges), Array(4).fill("light.hall"));
  assert.ok(ranges.every(({ start }) => start !== custom + "entity: ".length));
  assert.deepEqual(
    evidenceRanges("dashboard", text, { kind: "device", id: hub }),
    [],
  );
});

test("fail closed on broken YAML, anchors, tags and IDs that only appear in prose", () => {
  const broken = `triggers:
  - trigger: state
    entity_id: light.hall
  bad: [`;
  assert.deepEqual(
    evidenceRanges("automation", broken, { kind: "entity", id: "light.hall" }),
    [],
  );
  const indirect = `description: Turns on light.hall when ${hub} is pressed
actions:
  - action: light.turn_on
    target:
      entity_id: &lamp light.hall
      device_id: !input remote
  - action: light.turn_off
    target:
      entity_id: *lamp`;
  assert.deepEqual(
    evidenceRanges("automation", indirect, {
      kind: "entity",
      id: "light.hall",
    }),
    [],
  );
  assert.deepEqual(
    evidenceRanges("automation", indirect, { kind: "device", id: hub }),
    [],
  );
  assert.deepEqual(
    evidenceRanges("automation", "", { kind: "entity", id: "light.hall" }),
    [],
  );
});

test("keep offsets on the ID across quotes and CRLF line endings", () => {
  const text = `sequence:\r\n  - action: light.turn_on\r\n    target:\r\n      entity_id: "light.hall"\r\n  - variables:\r\n      level: '{{ state_attr(''light.hall'', ''brightness'') }}'`;
  const ranges = evidenceRanges("script", text, {
    kind: "entity",
    id: "light.hall",
  });
  assert.deepEqual(marked(text, ranges), ["light.hall", "light.hall"]);
});
