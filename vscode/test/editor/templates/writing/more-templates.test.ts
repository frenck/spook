import assert from "node:assert/strict";
import test from "node:test";

import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";
import { templateChoices } from "../../../../src/editor/templates/writing/named.ts";

const states = [
  {
    id: "light.hall",
    name: "Hallway",
    state: "on",
    attributeNames: ["brightness", "color_mode", "friendly_name"],
    numericAttributeNames: ["brightness"],
  },
  { id: "light.sofa", name: "Sofa", state: "off" },
  { id: "switch.2nd", name: "Second plug", state: "off" },
  {
    id: "binary_sensor.window",
    name: "Kitchen",
    state: "off",
    deviceClass: "window",
  },
];
const registry = targetRegistry({
  entities: [{ id: "light.sofa", area_id: "living_room" }],
  areas: [{ id: "living_room", name: "Living room" }],
  devices: [],
  floors: [],
  labels: [],
});
const data = {
  entities: async () => states,
  targets: async () => registry,
  domainTitles: async () => ({ "component.light.title": "Light" }),
} as unknown as HomeData;

async function codes(query: string, quote = "'") {
  const choices = await templateChoices(data, { start: 0, query, quote });
  return choices.map(({ code }) => code);
}

test("an attribute by its name, with or without a limit", async () => {
  const read = "state_attr('light.hall', 'brightness')";
  assert.equal((await codes("hallway brightness"))[0], read);
  assert.deepEqual(await codes("hallway brightness above 50"), [
    read + " | float(0) > 50",
  ]);
  assert.deepEqual(await codes("hallway brightness between 10 and 50"), [
    `10 < ${read} | float(0) < 50`,
  ]);
  // A color mode is not a number.
  assert.deepEqual(await codes("hallway color above 5"), []);
});

test("how many, whether there are any, and which ones", async () => {
  const on = "states.light | selectattr('state', 'eq', 'on')";
  assert.deepEqual((await codes("lights on")).slice(0, 3), [
    on + " | list | count",
    on + " | list | count > 0",
    on + " | map(attribute='name') | join(', ')",
  ]);
  assert.equal((await codes("any lights on"))[0], on + " | list | count > 0");
  assert.equal(
    (await codes("lights off", '"'))[0],
    'states.light | selectattr("state", "eq", "off") | list | count',
  );
});

test("a count can be about one room, and about windows", async () => {
  const room = await codes("lights on in the living room");
  assert.equal(
    room[0],
    "states.light | selectattr('entity_id', 'in', area_entities('living_room'))" +
      " | selectattr('state', 'eq', 'on') | list | count",
  );
  for (const query of ["windows open", "any window open"])
    assert.match(
      (await codes(query))[0],
      /^states\.binary_sensor \| selectattr\('attributes\.device_class', 'eq', 'window'\) \| selectattr\('state', 'eq', 'on'\)/,
    );
});

test("one light is not a count", async () => {
  for (const code of await codes("hallway light on"))
    assert.ok(!code.includes("count"), code);
});

test("how long ago something changed", async () => {
  assert.deepEqual(await codes("minutes since hallway"), [
    "(now() - states.light.hall.last_changed).total_seconds() // 60",
    "time_since(states.light.hall.last_changed)",
  ]);
  assert.equal(
    (await codes("second plug since"))[1],
    "time_since(states.switch['2nd'].last_changed)",
  );
});

test("there is always a suggestion while typing", async () => {
  for (const [query, from] of [
    ["lights on in living room", 6],
    ["windows open", 7],
    ["hallway brightness", 3],
    ["hallway since", 3],
  ] as const)
    for (let length = from; length <= query.length; length++) {
      const typed = query.slice(0, length);
      assert.ok((await codes(typed)).length, typed);
    }
});
