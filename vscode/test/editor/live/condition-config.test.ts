import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { conditionConfig } from "../../../src/editor/live/condition-config.ts";

function config(text: string) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  });
  assert.ok(isMap(contents));
  return conditionConfig(contents);
}

test("observe any matching entity and preserve state lists and attribute types", () => {
  assert.deepEqual(
    config(`condition: state
entity_id: [climate.office, climate.hall]
attribute: temperature
match: any
state: [18, 19.5]
enabled: true
alias: Warm rooms`),
    {
      condition: "state",
      entity_id: ["climate.office", "climate.hall"],
      attribute: "temperature",
      match: "any",
      state: [18, 19.5],
    },
  );
  assert.equal(
    config(
      "condition: state\nentity_id: light.a\nattribute: active\nstate: false",
    )?.state,
    false,
  );
});

test("numeric comparisons track literal attributes and supported threshold entities", () => {
  for (const domain of ["number", "input_number", "sensor", "zone"]) {
    const above = domain + ".limit";
    assert.deepEqual(
      config(`condition: numeric_state
entity_id: sensor.battery
attribute: voltage
above: ${above}
below: 5.2`),
      {
        condition: "numeric_state",
        entity_id: "sensor.battery",
        attribute: "voltage",
        above,
        below: 5.2,
      },
    );
  }
});

test("preserve literal state durations for Home Assistant polling", () => {
  for (const period of ["00:01:00", 60, { minutes: 1, seconds: 0 }]) {
    const row = {
      condition: "state",
      entity_id: "light.a",
      state: ["on", "open"],
      match: "all",
      for: period,
    };
    assert.deepEqual(config(JSON.stringify(row)), row);
  }
});

test("skip unsupported comparisons, templates, unsafe IDs and disabled conditions", () => {
  for (const fields of [
    "state: []",
    "state: [on, true]",
    "state: !input desired",
    'state: ["{{ secret }}"]',
    "state: on\nfor: {seconds: -2}",
    "state: on\nfor: {other: 1}",
    "state: on\nfor: 60\nattribute: mode",
    "state: [on, input_select.mode]\nfor: 60",
    "state: on\nmatch: none",
    "state: on\nenabled: false",
    "state: on\nenabled: '{{ true }}'",
    "state: on\nattribute: '{{ field }}'",
    "state: on\nextra: bad",
    "state: on\n<<: *defaults",
    "state: on\nfor: '{{ seconds }}'",
  ])
    assert.equal(
      config("condition: state\nentity_id: light.a\n" + fields),
      undefined,
      fields,
    );
  for (const fields of [
    "above: switch.room",
    "above: sensor.bad__name",
    "below: .inf",
    "below: '{{ limit }}'",
    "above: 2\nmatch: any",
    "above: 2\nfor: 60",
    "above: 2\nvalue_template: '{{ value }}'",
  ])
    assert.equal(
      config("condition: numeric_state\nentity_id: light.a\n" + fields),
      undefined,
      fields,
    );
  for (const id of [
    "[]",
    "sensor._a",
    "[sensor.a, other]",
    "!input sensor.a",
    JSON.stringify(Array(17).fill("sensor.a")),
  ])
    assert.equal(
      config("condition: state\nstate: on\nentity_id: " + id),
      undefined,
      id,
    );
});
