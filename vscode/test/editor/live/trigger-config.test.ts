import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { triggerConfig } from "../../../src/editor/live/trigger-config.ts";

function config(text: string) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  });
  assert.ok(isMap(contents));
  return triggerConfig(contents);
}

test("keep explicit null and state lists distinct from omitted filters", () => {
  assert.deepEqual(
    config(`platform: state
entity_id: [light.hall, light.room]
from:
not_to: [off, unknown]
enabled: true
id: lights
alias: Lights`),
    {
      trigger: "state",
      entity_id: ["light.hall", "light.room"],
      from: null,
      not_to: ["off", "unknown"],
    },
  );
  const state = { trigger: "state", entity_id: "light.hall" };
  for (const extra of [
    {},
    { to: null },
    { not_from: ["unknown", "unavailable"], to: ["on", "off"] },
  ]) {
    const row = { ...state, ...extra };
    assert.deepEqual(config(JSON.stringify(row)), row);
  }
});

test("allow literal attribute matching and static durations on state and numeric triggers", () => {
  for (const period of [
    "00:05:00",
    12,
    { minutes: 1, seconds: 0, milliseconds: 50 },
  ]) {
    for (const filter of [
      { trigger: "state", attribute: "brightness", from: [0, 1], to: 255 },
      { trigger: "state", attribute: "active", to: false },
      {
        trigger: "numeric_state",
        attribute: "voltage",
        above: "input_number.limit",
        below: 30,
      },
      { trigger: "numeric_state", above: -1.25, below: 0 },
    ]) {
      const row = { ...filter, entity_id: "sensor.room", for: period };
      assert.deepEqual(config(JSON.stringify(row)), row);
    }
  }
});

test("reject ambiguous, indirect or dynamic trigger subscriptions", () => {
  for (const fields of [
    "enabled: false",
    "platform: state",
    "id: '{{ id }}'",
    "device_id: one",
    "to: true",
    "from: []",
    "to: [on, null]",
    "to: [on, '{{ state }}']",
    "from: null\nnot_from: off",
    "to: on\nnot_to: off",
    "to: !input desired",
    "attribute: '{{ field }}'",
    "attribute: []",
    "attribute: x\nfrom: .nan",
    "for: '{{ duration }}'",
    "for: -1",
    "for: 1e99",
    "for: 00:70:10",
    "for: {}",
    "for: {seconds: '{{ delay }}'}",
    "for: {days: -1}",
    "for: {hours: .inf}",
    "for: {weeks: 5}",
    "to: &value on\nfrom: *value",
  ])
    assert.equal(
      config("trigger: state\nentity_id: light.hall\n" + fields),
      undefined,
      fields,
    );

  for (const fields of [
    "",
    "above: 10\nbelow: 3",
    "above: '10'\nbelow: '3'",
    "above: '1e9999'",
    "above: 'NaN'",
    "above: '0x10'",
    "above: ''",
    "above: !input 20",
    "below: light.a",
    "above: sensor.bad__name",
    "above: .nan",
    "above: '{{ limit }}'",
    "above: 10\nvalue_template: '{{ value }}'",
    "above: 2\nto: on",
  ])
    assert.equal(
      config("trigger: numeric_state\nentity_id: sensor.a\n" + fields),
      undefined,
      fields,
    );

  for (const trigger of ["event", "webhook", "mqtt", "template", "device"])
    assert.equal(
      config("trigger: " + trigger + "\nentity_id: light.a"),
      undefined,
    );
  for (const id of [
    "[]",
    "light._a",
    "[light.hall, other]",
    "!input light.target",
    JSON.stringify(Array(17).fill("light.hall")),
  ])
    assert.equal(config("trigger: state\nentity_id: " + id), undefined, id);
});

test("a note does not keep a trigger from being followed", () => {
  assert.deepEqual(
    config("trigger: state\nnote: Only the hall\nentity_id: light.hall"),
    { trigger: "state", entity_id: "light.hall" },
  );
});
