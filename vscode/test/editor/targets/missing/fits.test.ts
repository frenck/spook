import assert from "node:assert/strict";
import test from "node:test";

import { type Home, ids, missingHost, type Row } from "./host.ts";

function states(...list: [id: string, state?: string, attributes?: object][]) {
  return list.map(([entity_id, state = "on", attributes = {}]) => ({
    entity_id,
    state,
    attributes,
  }));
}

async function offered(text: string, home: Partial<Home>) {
  const host = missingHost(text, home);
  await host.run("Escape");
  return host.pickers[0];
}

const headings = (rows: Row[]) =>
  rows.filter(({ answer }) => !answer).map(({ label }) => label);

test("what an action takes comes first, and the rest is still there", async () => {
  const text = `triggers: []
actions:
  - action: lock.lock
    target: {entity_id: switch.old_door}
`;
  const picker = await offered(text, {
    states: states(["switch.old_door_two"], ["lock.front"]),
    services: { lock: { lock: { target: { entity: { domain: "lock" } } } } },
  });
  assert.deepEqual(ids(picker), ["lock.front", "switch.old_door_two"]);
  assert.deepEqual(headings(picker.items), [
    "What fits first",
    "Everything else",
  ]);
  assert.match(picker.items.at(-1)!.detail!, /^Does not fit where it is used/);
});

test("a target has to fit every place it is used", async () => {
  const text = `triggers:
  - trigger: numeric_state
    entity_id: sensor.old
    above: 5
actions: []
`;
  const picker = await offered(text, {
    states: states(
      ["sensor.old_text", "sunny"],
      ["sensor.power", "12", { unit_of_measurement: "W" }],
      ["sensor.old_away", "unavailable"],
    ),
  });
  assert.deepEqual(ids(picker), [
    "sensor.old_away",
    "sensor.power",
    "sensor.old_text",
  ]);
});

test("the ID of the missing one can name a device class", async () => {
  const text = `triggers:
  - trigger: state
    entity_id: binary_sensor.hall_motion
actions: []
`;
  const picker = await offered(text, {
    states: states(
      ["binary_sensor.halo"],
      ["binary_sensor.halt", "on", { device_class: "motion" }],
    ),
  });
  assert.deepEqual(ids(picker), ["binary_sensor.halt", "binary_sensor.halo"]);
});

test("an area fits when something in it does", async () => {
  const text = `triggers: []
actions:
  - action: light.turn_on
    target: {area_id: old_room}
`;
  const picker = await offered(text, {
    entities: [
      { id: "light.lamp", area_id: "study" },
      { id: "sensor.heat", area_id: "old_rooms" },
    ],
    areas: [{ id: "old_rooms" }, { id: "study" }, { id: "empty" }],
    states: states(["light.lamp"], ["sensor.heat"]),
    services: {
      light: { turn_on: { target: { entity: [{ domain: ["light"] }] } } },
    },
  });
  assert.deepEqual(ids(picker), ["study", "empty", "old_rooms"]);
});

test("without anything to go by, no list claims to fit", async () => {
  const text = `triggers: []
actions:
  - action: homeassistant.turn_on
    target: {label_id: old}
`;
  const picker = await offered(text, {
    labels: [{ id: "one" }, { id: "two" }],
    services: { homeassistant: { turn_on: { target: { entity: {} } } } },
  });
  assert.deepEqual(headings(picker.items), ["In this home"]);
});

test("a home without labels can only skip", async () => {
  const text = `triggers: []
actions:
  - action: light.turn_on
    target: {label_id: old}
`;
  const picker = await offered(text, {});
  assert.deepEqual(
    picker.items.map(({ label }) => label),
    ["Skip"],
  );
});
