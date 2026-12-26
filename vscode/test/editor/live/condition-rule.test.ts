import assert from "node:assert/strict";
import test from "node:test";

import { entityCatalog } from "../../../src/editor/home/entities.ts";
import {
  conditionRule,
  conditionValues,
} from "../../../src/editor/live/condition-rule.ts";

const state = { condition: "state", entity_id: "light.hall", state: "on" };
const numeric = {
  condition: "numeric_state",
  entity_id: "sensor.room",
  above: "input_number.limit",
  below: 30,
};
const entities = entityCatalog([
  {
    entity_id: "light.hall",
    state: "on",
    attributes: {
      friendly_name: "Hall light",
      brightness: 0,
      access_token: "private",
      rgb_color: [1, 2, 3],
    },
  },
  {
    entity_id: "sensor.room",
    state: "21",
    attributes: { friendly_name: "Room", unit_of_measurement: "°C" },
  },
  {
    entity_id: "input_number.limit",
    state: "19",
    attributes: { unit_of_measurement: "°C" },
  },
]);

test("describe any or all entities and literal state alternatives", () => {
  assert.equal(conditionRule(state), "Hall must be “on”.");
  const pair = { ...state, entity_id: ["light.hall", "light.study"] };
  assert.equal(conditionRule(pair), "Both entities must be “on”.");
  assert.equal(
    conditionRule({ ...pair, match: "any", state: ["on", "off"] }),
    "At least one of 2 entities must be “on” or “off”.",
  );
  assert.equal(
    conditionRule({ ...state, attribute: "brightness", state: 0 }),
    "Hall · Brightness must be 0.",
  );
  assert.equal(
    conditionRule({ ...state, attribute: "restored", state: false }),
    "Hall · Restored must be false.",
  );
});

test("show literal time requirements without guessing dynamic values", () => {
  for (const period of ["00:01:00", { minutes: 1 }]) {
    assert.equal(
      conditionRule({ ...state, for: period }),
      "Hall must be “on” for 1 minute.",
    );
  }
  assert.equal(
    conditionRule({ ...state, for: 30 }),
    "Hall must be “on” for 30 seconds.",
  );
  assert.equal(
    conditionRule({ ...state, for: { hours: 1, minutes: 12 } }),
    "Hall must be “on” for 1 hour, 12 minutes.",
  );
  for (const config of [
    { ...state, for: "{{ delay }}" },
    { ...state, for: { minutes: -1 } },
    { ...state, state: ["on", {}] },
    { ...state, match: "some" },
    { ...numeric, above: "{{ limit }}" },
    { ...numeric, below: Infinity },
    { ...numeric, value_template: "{{ value }}" },
    { ...numeric, attribute: "{{ name }}" },
  ])
    assert.equal(conditionRule(config), undefined);
});

test("order the current reading before the threshold and cap facts at two", () => {
  assert.equal(
    conditionRule(numeric),
    "Room must be above Limit and below 30.",
  );
  assert.deepEqual(conditionValues(numeric, entities), [
    { label: "Room", value: "21 °C" },
    { label: "Limit", value: "19 °C" },
  ]);
  assert.deepEqual(
    conditionValues(
      {
        ...state,
        entity_id: ["light.hall", "sensor.room", "input_number.limit"],
      },
      entities,
    ),
    [
      { label: "Hall light", value: "on" },
      { label: "Room", value: "21 °C" },
    ],
  );
});

test("compare brightness in raw units and never show arbitrary attributes", () => {
  assert.deepEqual(
    conditionValues({ ...state, attribute: "brightness", state: 0 }, entities),
    [{ label: "Hall light · Brightness", value: "0" }],
  );
  for (const attribute of [
    "access_token",
    "rgb_color",
    "unknown",
    "constructor",
  ])
    assert.deepEqual(conditionValues({ ...state, attribute }, entities), []);
  assert.deepEqual(conditionValues(state, []), []);
});

test("quoted decimals are thresholds even when they resemble entity IDs", () => {
  assert.equal(
    conditionRule({ ...numeric, above: "19.5" }),
    "Room must be above 19.5 and below 30.",
  );
});

test("a sensor and its threshold helper sharing a name remain distinguishable", () => {
  const rule = { ...numeric, above: "input_number.room" };
  assert.equal(
    conditionRule(rule),
    "sensor.room must be above input_number.room and below 30.",
  );
  assert.deepEqual(
    conditionValues(rule, [
      ...entities,
      { id: "input_number.room", name: "Room", state: "18" },
    ]),
    [
      { label: "sensor.room", value: "21 °C" },
      { label: "input_number.room", value: "18" },
    ],
  );
});
