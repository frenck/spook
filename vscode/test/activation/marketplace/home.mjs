// The home in the pictures of the Marketplace page: a few rooms, automations
// people recognize, and a dashboard worth looking at.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stringify as write } from "yaml";

import { withSocket } from "../web/home/dashboard.mjs";

export const homeName = "Canal House";

// Home Assistant reads `on` as true, so that one needs its quotes.
const stringify = (value) => write(value, { version: "1.1" });

const lights = {
  hallway: ["Hallway light", "Hallway", 0],
  living_room: ["Living room light", "Living room", 180],
  reading_lamp: ["Reading lamp", "Living room", 110],
  christmas_tree: ["Christmas tree", "Living room", 255],
  kitchen_island: ["Kitchen island", "Kitchen", 200],
  bedroom: ["Bedside lamp", "Bedroom", 0],
};

const rooms = {
  "Ground floor": {
    Hallway: "mdi:door-open",
    Kitchen: "mdi:countertop",
    "Living room": "mdi:sofa",
  },
  Upstairs: { Bedroom: "mdi:bed", Bathroom: "mdi:shower" },
};

const categories = {
  Appliances: ["mdi:washing-machine", ["washing_machine_finished"]],
  Climate: ["mdi:thermostat", ["heating_down_at_night"]],
  Covers: ["mdi:curtains", ["curtains_at_sunset"]],
  Lighting: [
    "mdi:lightbulb",
    ["hallway_light_on_motion", "wake_up_light", "christmas_tree_on_at_dusk"],
  ],
  Safety: ["mdi:shield-home", ["front_door_left_open"]],
};

const number = (name, initial, max, unit) => ({
  name,
  min: 0,
  max,
  step: 0.1,
  initial,
  ...(unit && { unit_of_measurement: unit }),
});

function light(id, name) {
  const output = "input_number." + id + "_output";
  const set = (value) => [
    {
      action: "input_number.set_value",
      target: { entity_id: output },
      data: { value },
    },
  ];
  return {
    name,
    default_entity_id: "light." + id,
    unique_id: "light_" + id,
    state: `{{ states('${output}') | int(0) > 0 }}`,
    level: `{{ states('${output}') | int(0) }}`,
    turn_on: set(255),
    turn_off: set(0),
    set_level: set("{{ brightness }}"),
  };
}

function sensor(id, name, state, device_class, unit_of_measurement) {
  return {
    name,
    default_entity_id: "sensor." + id,
    unique_id: "sensor_" + id,
    state,
    device_class,
    unit_of_measurement,
    state_class: "measurement",
  };
}

const configuration = {
  input_boolean: {
    hallway_motion_seen: { name: "Hallway motion seen", initial: false },
    sleep_mode: { name: "Sleep mode", initial: true, icon: "mdi:sleep" },
    alarm_clock: { name: "Alarm clock", initial: false, icon: "mdi:alarm" },
    boiler: { name: "Boiler", initial: true, icon: "mdi:water-boiler" },
  },
  input_number: {
    hallway_lux: number("Hallway brightness", 12, 1000, "lx"),
    curtains: number("Curtains position", 60, 100),
    ...Object.fromEntries(
      Object.entries(lights).map(([id, [name, , level]]) => [
        id + "_output",
        number(name + " output", level, 255),
      ]),
    ),
  },
  template: [
    {
      light: Object.entries(lights).map(([id, [name]]) => light(id, name)),
      sensor: [
        sensor(
          "hallway_light_level",
          "Hallway light level",
          "{{ states('input_number.hallway_lux') }}",
          "illuminance",
          "lx",
        ),
        sensor(
          "living_room_temperature",
          "Living room temperature",
          "20.6",
          "temperature",
          "°C",
        ),
        sensor(
          "washing_machine_power",
          "Washing machine power",
          "3.2",
          "power",
          "W",
        ),
      ],
      binary_sensor: [
        {
          name: "Hallway motion",
          default_entity_id: "binary_sensor.hallway_motion",
          unique_id: "hallway_motion",
          state: "{{ is_state('input_boolean.hallway_motion_seen', 'on') }}",
          device_class: "motion",
        },
        {
          name: "Front door",
          default_entity_id: "binary_sensor.front_door",
          unique_id: "front_door",
          state: "{{ false }}",
          device_class: "door",
        },
      ],
      cover: [
        {
          name: "Living room curtains",
          default_entity_id: "cover.living_room_curtains",
          unique_id: "living_room_curtains",
          device_class: "curtain",
          position: "{{ states('input_number.curtains') | int(0) }}",
          set_cover_position: [
            {
              action: "input_number.set_value",
              target: { entity_id: "input_number.curtains" },
              data: { value: "{{ position }}" },
            },
          ],
        },
      ],
    },
  ],
  climate: [
    {
      platform: "generic_thermostat",
      name: "Living room thermostat",
      unique_id: "living_room_thermostat",
      heater: "input_boolean.boiler",
      target_sensor: "sensor.living_room_temperature",
      min_temp: 15,
      max_temp: 25,
      target_temp: 21,
      initial_hvac_mode: "heat",
    },
  ],
};

const turnOn = (id, data) => ({
  action: "light.turn_on",
  target: { entity_id: "light." + id },
  ...(data && { data }),
});

const automations = [
  {
    id: "hallway_light_on_motion",
    alias: "Hallway light on motion",
    triggers: [
      {
        trigger: "state",
        entity_id: "binary_sensor.hallway_motion",
        to: "on",
      },
    ],
    conditions: [
      {
        condition: "numeric_state",
        entity_id: "sensor.hallway_light_level",
        below: 20,
      },
    ],
    actions: [
      turnOn("hallway", {
        brightness_pct:
          "{{ 15 if is_state('input_boolean.sleep_mode', 'on') else 80 }}",
      }),
    ],
    mode: "single",
  },
  {
    id: "wake_up_light",
    alias: "Wake-up light",
    description: "A slow sunrise next to the bed.",
    triggers: [
      { trigger: "state", entity_id: "input_boolean.alarm_clock", to: "on" },
    ],
    actions: [
      {
        alias: "How bright does it get?",
        variables: {
          sleeping: "{{ is_state('input_boolean.sleep_mode', 'on') }}",
          level: "{{ 60 if sleeping else 100 }}",
        },
      },
      {
        alias: "Brighter, one step at a time",
        repeat: {
          count: 5,
          sequence: [
            { variables: { brightness: "{{ level * repeat.index // 5 }}" } },
            turnOn("bedroom", { brightness_pct: "{{ brightness }}" }),
            { delay: { seconds: 2 } },
          ],
        },
      },
    ],
    mode: "single",
  },
  {
    id: "washing_machine_finished",
    alias: "Washing machine finished",
    triggers: [
      {
        trigger: "numeric_state",
        entity_id: "sensor.washing_machine_power",
        below: 5,
        for: "00:02:00",
      },
    ],
    actions: [turnOn("kitchen_island", { flash: "short" })],
  },
  {
    id: "curtains_at_sunset",
    alias: "Curtains at sunset",
    triggers: [{ trigger: "sun", event: "sunset" }],
    actions: [
      {
        action: "cover.close_cover",
        target: { entity_id: "cover.living_room_curtains" },
      },
    ],
  },
  {
    id: "heating_down_at_night",
    alias: "Heating down at night",
    triggers: [{ trigger: "time", at: "22:30:00" }],
    actions: [
      {
        action: "climate.set_temperature",
        target: { entity_id: "climate.living_room_thermostat" },
        data: { temperature: 17 },
      },
    ],
  },
  {
    id: "front_door_left_open",
    alias: "Front door left open",
    triggers: [
      {
        trigger: "state",
        entity_id: "binary_sensor.front_door",
        to: "on",
        for: "00:05:00",
      },
    ],
    actions: [turnOn("hallway", { flash: "long" })],
  },
  {
    id: "christmas_tree",
    alias: "Christmas tree on at dusk",
    triggers: [{ trigger: "sun", event: "sunset", offset: "-00:30:00" }],
    actions: [turnOn("christmas_tree")],
  },
];

const scripts = {
  movie_night: {
    alias: "Movie night",
    icon: "mdi:movie-open",
    sequence: [turnOn("living_room", { brightness_pct: 20 })],
  },
  good_night: {
    alias: "Good night",
    icon: "mdi:weather-night",
    sequence: [
      { action: "light.turn_off", target: { entity_id: "light.living_room" } },
    ],
  },
};

const scenes = [
  {
    id: "cozy_evening",
    name: "Cozy evening",
    entities: { "light.reading_lamp": { state: "on" } },
  },
];

export const dashboardTitle = "Christmas";

const dimmer = (entity, name, icon) => ({
  type: "tile",
  entity,
  name,
  ...(icon && { icon }),
  features: [{ type: "light-brightness" }],
});

const dashboard = {
  views: [
    {
      title: "Christmas",
      path: "christmas",
      type: "sections",
      max_columns: 2,
      sections: [
        {
          type: "grid",
          cards: [
            {
              type: "heading",
              heading: "Living room",
              icon: "mdi:sofa",
              badges: [
                { type: "entity", entity: "sensor.living_room_temperature" },
              ],
            },
            dimmer("light.christmas_tree", "Christmas tree", "mdi:pine-tree"),
            dimmer("light.reading_lamp", "Reading lamp", "mdi:floor-lamp"),
            {
              type: "tile",
              entity: "cover.living_room_curtains",
              name: "Curtains",
              features: [{ type: "cover-position" }],
            },
            {
              type: "tile",
              entity: "climate.living_room_thermostat",
              name: "Thermostat",
              features: [{ type: "target-temperature" }],
            },
          ],
        },
        {
          type: "grid",
          cards: [
            { type: "heading", heading: "Tonight", icon: "mdi:creation" },
            {
              type: "tile",
              entity: "script.movie_night",
              name: "Movie night",
              color: "purple",
            },
            {
              type: "tile",
              entity: "script.good_night",
              name: "Good night",
              color: "indigo",
            },
            {
              type: "heading",
              heading: "Hallway",
              icon: "mdi:door-open",
            },
            dimmer("light.hallway", "Hallway light"),
            {
              type: "tile",
              entity: "sensor.hallway_light_level",
              name: "Light level",
            },
            {
              type: "tile",
              entity: "binary_sensor.front_door",
              name: "Front door",
            },
          ],
        },
      ],
    },
  ],
};

export function prepare(config) {
  const settings = join(config, "configuration.yaml");
  writeFileSync(
    settings,
    readFileSync(settings, "utf8").replace("Test Home", homeName) +
      "scene: !include scenes.yaml\n" +
      stringify(configuration),
  );
  writeFileSync(join(config, "automations.yaml"), stringify(automations));
  writeFileSync(join(config, "scripts.yaml"), stringify(scripts));
  writeFileSync(join(config, "scenes.yaml"), stringify(scenes));
}

// The rooms, the dashboard, and one real run of the hallway automation.
export async function furnish({ url, token }) {
  await withSocket(url, token, async (command) => {
    const act = (domain, service, target, service_data) =>
      command("call_service", { domain, service, target, service_data });

    for (const { area_id } of await command("config/area_registry/list"))
      await command("config/area_registry/delete", { area_id });
    const areas = {};
    for (const [level, [floor, names]] of Object.entries(rooms).entries()) {
      const { floor_id } = await command("config/floor_registry/create", {
        name: floor,
        level,
      });
      for (const [name, icon] of Object.entries(names)) {
        const { area_id } = await command("config/area_registry/create", {
          name,
          icon,
          floor_id,
        });
        areas[name] = area_id;
      }
    }
    for (const [name, [icon, ids]] of Object.entries(categories)) {
      const { category_id } = await command("config/category_registry/create", {
        scope: "automation",
        name,
        icon,
      });
      for (const id of ids)
        await command("config/entity_registry/update", {
          entity_id: "automation." + id,
          categories: { automation: category_id },
        });
    }
    const place = (entity_id, room) =>
      command("config/entity_registry/update", {
        entity_id,
        area_id: areas[room],
      });
    for (const [id, [, room]] of Object.entries(lights))
      await place("light." + id, room);
    await place("binary_sensor.hallway_motion", "Hallway");
    await place("binary_sensor.front_door", "Hallway");
    await place("sensor.hallway_light_level", "Hallway");
    await place("sensor.living_room_temperature", "Living room");
    await place("cover.living_room_curtains", "Living room");
    await place("sensor.washing_machine_power", "Kitchen");

    await command("frontend/set_user_data", {
      key: "language",
      value: { language: "en", number_format: "language", time_format: "24" },
    });
    await act("frontend", "set_theme", undefined, {
      name: "Spook 👻",
      name_dark: "Spook 👻",
    });
    await command("lovelace/dashboards/create", {
      url_path: "dashboard-christmas",
      title: dashboardTitle,
      icon: "mdi:pine-tree",
    });
    await command("lovelace/config/save", {
      url_path: "dashboard-christmas",
      config: dashboard,
    });
    // The dashboards of the test home make way for those of a real one.
    for (const { id } of await command("lovelace/dashboards/list"))
      if (id !== "dashboard_christmas")
        await command("lovelace/dashboards/delete", { dashboard_id: id });
    for (const [url_path, title, icon] of [
      ["dashboard-garden", "Garden", "mdi:flower"],
      ["dashboard-tablet", "Kitchen tablet", "mdi:tablet"],
    ]) {
      await command("lovelace/dashboards/create", { url_path, title, icon });
      await command("lovelace/config/save", {
        url_path,
        config: { views: [{ title, cards: [] }] },
      });
    }

    // Everything ran at least once, and the lights are back where they were.
    for (const id of [
      "christmas_tree_on_at_dusk",
      "curtains_at_sunset",
      "washing_machine_finished",
    ])
      await act("automation", "trigger", { entity_id: "automation." + id });
    await act("input_number", "set_value", undefined, {
      entity_id: "input_number.curtains",
      value: 60,
    });
    await act("input_boolean", "turn_on", {
      entity_id: "input_boolean.hallway_motion_seen",
    });
  });
}

// The alarm clock starts the wake-up light.
export const wakeUp = ({ url, token }) =>
  withSocket(url, token, (command) =>
    command("call_service", {
      domain: "input_boolean",
      service: "turn_on",
      target: { entity_id: "input_boolean.alarm_clock" },
    }),
  );
