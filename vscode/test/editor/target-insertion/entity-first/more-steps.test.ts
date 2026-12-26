import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { scriptIdentities } from "../../../../src/editor/scripts/identities.ts";
import { stepChoices } from "../../../../src/editor/target-insertion/entity-first/more-steps.ts";
import type { SpokenQuery } from "../../../../src/editor/target-insertion/entity-first/steps.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

const target = (domain: string) => ({ entity: [{ domain: [domain] }] });
const services = {
  light: {
    turn_on: { name: "Turn on", target: target("light") },
    turn_off: { name: "Turn off", target: target("light") },
  },
  cover: {
    close_cover: { name: "Close", target: target("cover") },
    open_cover: { name: "Open", target: target("cover") },
    set_cover_position: {
      name: "Set position",
      target: target("cover"),
      fields: { position: { required: true } },
    },
  },
  climate: {
    set_temperature: { name: "Set temperature", target: target("climate") },
    set_hvac_mode: {
      name: "Set mode",
      target: target("climate"),
      fields: { hvac_mode: { required: true } },
    },
  },
  media_player: {
    volume_set: {
      name: "Set volume",
      target: target("media_player"),
      fields: { volume_level: { required: true } },
    },
  },
  input_select: {
    select_option: {
      name: "Select",
      target: target("input_select"),
      fields: { option: { required: true } },
    },
  },
  timer: { start: { name: "Start", target: target("timer") } },
  script: {
    turn_on: { name: "Turn on", target: target("script") },
    movie: { name: "Movie night", fields: { scene: { required: true } } },
  },
  notify: {
    mobile_app_phone: {
      name: "Send a notification via mobile_app_phone",
      fields: { message: { required: true }, title: {} },
    },
    send_message: { name: "Send message", target: target("notify") },
  },
};
const states = [
  {
    id: "light.sofa",
    name: "Sofa lamp",
    state: "on",
    colorModes: ["color_temp", "xy"],
  },
  {
    id: "light.closet",
    name: "Closet",
    state: "on",
    colorModes: ["onoff"],
  },
  { id: "light.desk", name: "Desk 2", state: "on", colorModes: ["brightness"] },
  { id: "cover.blind", name: "Blind", state: "open" },
  {
    id: "climate.heater",
    name: "Heater",
    state: "heat",
    actionOptions: { hvac_modes: ["off", "heat"] },
  },
  { id: "media_player.tv", name: "TV", state: "on" },
  {
    id: "input_select.mode",
    name: "Mode",
    state: "Home",
    options: ["Home", "Party time"],
  },
  { id: "timer.egg", name: "Egg", state: "idle" },
  { id: "script.movie", name: "Movie night", state: "off" },
];
const registry = targetRegistry({
  entities: states.map(({ id }) => ({
    id,
    area_id: ["light.sofa", "light.closet", "cover.blind"].includes(id)
      ? "living_room"
      : undefined,
  })),
  areas: [{ id: "living_room", name: "Living room", floor_id: "ground" }],
  floors: [{ id: "ground", name: "Downstairs" }],
  devices: [],
  labels: [],
});
const data = {
  actions: async () => ({ services, actions: [] }),
  entities: async () => states,
  targets: async () => registry,
  domainTitles: async () => ({ "component.cover.title": "Blinds" }),
} as unknown as HomeData;
const slot = { start: 0, end: 0, prefix: "", indent: "", kind: "action" };

async function steps(query: string) {
  return (await stepChoices(data, { query, slot } as SpokenQuery)).map(
    ({ snippet }) => parse(snippet)[0],
  );
}

const on = (entity: string, data: object) => ({
  action: "light.turn_on",
  target: { entity_id: entity },
  data,
});

for (const [query, expected] of [
  ["sofa 50%", on("light.sofa", { brightness_pct: 50 })],
  ["set sofa to 50 percent", on("light.sofa", { brightness_pct: 50 })],
  ["sofa red", on("light.sofa", { color_name: "red" })],
  ["sofa 2700k", on("light.sofa", { color_temp_kelvin: 2700 })],
  ["sofa warm", on("light.sofa", { color_temp_kelvin: 2700 })],
  ["sofa red 30%", on("light.sofa", { color_name: "red", brightness_pct: 30 })],
  [
    "blind 30%",
    {
      action: "cover.set_cover_position",
      target: { entity_id: "cover.blind" },
      data: { position: 30 },
    },
  ],
  [
    "heater to 21.5°c",
    {
      action: "climate.set_temperature",
      target: { entity_id: "climate.heater" },
      data: { temperature: 21.5 },
    },
  ],
  [
    "heater off",
    {
      action: "climate.set_hvac_mode",
      target: { entity_id: "climate.heater" },
      data: { hvac_mode: "off" },
    },
  ],
  [
    "tv 35%",
    {
      action: "media_player.volume_set",
      target: { entity_id: "media_player.tv" },
      data: { volume_level: 0.35 },
    },
  ],
  [
    "mode party",
    {
      action: "input_select.select_option",
      target: { entity_id: "input_select.mode" },
      data: { option: "Party time" },
    },
  ],
  [
    "egg 6m",
    {
      action: "timer.start",
      target: { entity_id: "timer.egg" },
      data: { duration: "00:06:00" },
    },
  ],
] as const)
  test("a value goes along: " + query, async () => {
    assert.deepEqual((await steps(query))[0], expected);
  });

test("a value the entity cannot have is not written", async () => {
  for (const query of ["closet 50%", "desk red", "sofa 150%", "egg 50%"])
    for (const step of await steps(query)) assert.ok(!step.data, query);
});

test("a number in the name is about the name first", async () => {
  assert.deepEqual((await steps("desk 2"))[0], {
    action: "light.turn_on",
    target: { entity_id: "light.desk" },
  });
});

test("there is always a suggestion while someone types a value", async () => {
  for (const query of [
    "sofa red 30%",
    "set sofa to 50%",
    "sofa blue",
    "heater to 21.5°c",
    "living room 2700k",
    "living room lights off",
    "downstairs lights 50%",
    "all lights off",
    "run movie night",
    "notify phone",
  ])
    for (let length = 3; length <= query.length; length++) {
      const typed = query.slice(0, length);
      // The first word can still be anything.
      if (!/\S\s+\S/.test(typed) || typed.startsWith("set s")) continue;
      assert.ok((await steps(typed)).length, typed);
    }
});

test("a room, a floor or the whole home at once", async () => {
  assert.deepEqual(await steps("living room lights off"), [
    { action: "light.turn_off", target: { area_id: "living_room" } },
  ]);
  assert.deepEqual(await steps("turn off the lights in the living room"), [
    { action: "light.turn_off", target: { area_id: "living_room" } },
  ]);
  assert.deepEqual((await steps("living room blinds close"))[0], {
    action: "cover.close_cover",
    target: { area_id: "living_room" },
  });
  assert.deepEqual((await steps("living room 40%"))[0], {
    action: "light.turn_on",
    target: { area_id: "living_room" },
    data: { brightness_pct: 40 },
  });
  assert.deepEqual((await steps("downstairs lights off"))[0], {
    action: "light.turn_off",
    target: { floor_id: "ground" },
  });
  assert.deepEqual((await steps("all lights off"))[0], {
    action: "light.turn_off",
    target: { entity_id: "all" },
  });
  // Everything in the home is never a guess.
  for (const { target } of await steps("all off"))
    assert.notEqual(target?.entity_id, "all");
});

test("a script runs by its own action, with its inputs", async () => {
  for (const query of ["movie", "run movie"])
    assert.deepEqual((await steps(query))[0], {
      action: "script.movie",
      data: { scene: "$1" },
    });
});

test("a script that got another ID still runs by its own action", async () => {
  // Movie night is called script.movie now, and script.movie is the action of
  // another one.
  const actions = {
    ...services,
    script: {
      cinema: { name: "Movie night", fields: { seats: { required: true } } },
      movie: { name: "Old", fields: { scene: { required: true } } },
    },
  };
  const owned = (rows: [entity: string, key: string][]) =>
    ({
      ...data,
      actions: async () => ({ services: actions, actions: [] }),
      supportsScriptIdentities: true,
      scripts: async () =>
        scriptIdentities(
          rows.map(([entity_id, script_key]) => ({
            entity_id,
            script_key,
            ownership: "managed",
          })),
        ),
    }) as unknown as HomeData;
  const run = async (home: HomeData) =>
    (await stepChoices(home, { query: "run movie night", slot } as SpokenQuery))
      .filter(({ operation }) => operation === "Run")
      .map(({ entity, snippet }) => [entity, parse(snippet)[0]]);

  assert.deepEqual(
    await run(
      owned([
        ["script.movie", "cinema"],
        ["script.old", "movie"],
      ]),
    ),
    [["script.movie", { action: "script.cinema", data: { seats: "$1" } }]],
  );
  assert.deepEqual(await run(owned([["script.movie", "movie"]])), [
    ["script.movie", { action: "script.movie", data: { scene: "$1" } }],
  ]);

  // Nobody can tell which one it is.
  const unclear = owned([
    ["script.movie", "cinema"],
    ["script.cinema", "cinema"],
  ]);
  assert.deepEqual(await run(unclear), []);
  assert.deepEqual(await run(owned([])), []);
});

test("the names are looked up once for all kinds of steps", async () => {
  let reads = 0;
  const counted = {
    ...data,
    entities: async () => {
      reads++;
      return states;
    },
  } as unknown as HomeData;
  await stepChoices(counted, { query: "sofa 50%", slot } as SpokenQuery);
  // Once for the names, and once for what is in a room.
  assert.equal(reads, 2);
});

test("a notification goes to a device by its name", async () => {
  assert.deepEqual(await steps("notify phone"), [
    { action: "notify.mobile_app_phone", data: { message: "$1" } },
  ]);
});
