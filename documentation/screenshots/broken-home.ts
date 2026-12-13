/**
 * The broken home: one of everything Spook can find wrong, for the shots of
 * its repairs.
 *
 * Its own, as the small home shows what a list of repairs looks like, and how
 * Spook feels about one: with all of these in it, both would be no home
 * anybody knows. From seed-broken/, plus what only a setup flow or the
 * frontend can make.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  add,
  addSpook,
  checkEmojiFont,
  connect,
  ignoreOthers,
  LANGUAGE,
  nameAutomationsAfterTheirId,
  onboard,
  setOptions,
  setUpOwner,
  startContainer,
  waitFor,
  waitForRepairs,
  writeStorage,
  type Tokens,
} from "./home-assistant";
import { names } from "./names";

const here = dirname(fileURLToPath(import.meta.url));

// Handed from the setup to the screenshots, never committed.
const STATE_FILE = join(here, ".state", "broken.json");

// The entities that started out named after their IDs.
const NAMED = [
  "light.hallway_light",
  "switch.coffee_machine",
  "binary_sensor.front_door",
  "sensor.living_room_thermometer",
];

/** The views for the pictures of icons: Spook's, and somebody's own. */
function iconViews(name: (path: string) => string) {
  const section = (...cards: object[]) => [{ type: "grid", cards }];
  const tile = (entity: string, icon: string) => ({
    type: "tile",
    entity,
    icon,
  });
  const badge = (entity: string, icon: string) => ({
    type: "entity",
    entity,
    icon,
  });
  const button = (entity: string, icon: string) => ({
    type: "button",
    entity,
    icon,
    grid_options: { columns: 6, rows: 3 },
  });

  return [
    {
      path: "ghosts",
      title: "Spook",
      type: "sections",
      badges: [
        badge("light.hallway_light", "spook:happy"),
        badge("binary_sensor.front_door", "spook:ghost"),
      ],
      sections: section(
        tile("light.hallway_light", "spook:ghost"),
        tile("switch.coffee_machine", "spook:over-the-moon"),
        tile("binary_sensor.front_door", "spook:asleep"),
        tile("sensor.living_room_thermometer", "spook:looking"),
        button("switch.shed_light", "spook:puzzled"),
        button("switch.living_room_heater", "spook:waving"),
      ),
    },
    {
      path: "harbour",
      title: name("broken.harbour"),
      icon: "my:sail-boat",
      type: "sections",
      badges: [
        // By the name it had before.
        badge("switch.sailing", "my:boat"),
        badge("switch.shed_light", "my:garden-shed"),
      ],
      sections: section(
        {
          type: "heading",
          heading: name("broken.harbour"),
          icon: "my:garden-shed",
        },
        tile("switch.sailing", "my:sail-boat"),
        tile("switch.shed_light", "my:garden-shed"),
        button("switch.basketball", "my:ball"),
        button("switch.sailing", "my:sail-boat"),
      ),
    },
    {
      path: "heaters",
      title: name("broken.living_room_heater"),
      type: "sections",
      sections: section(
        tile("switch.living_room_heater", "my:heater"),
        tile("switch.bathroom_heater", "my:heater-fill"),
      ),
    },
  ];
}

// A user, a device and an integration that are gone, the way Home Assistant
// writes their IDs.
const GONE_USER = "3f1c9b7a5d2e48f0a6b4c8d1e7f20935";
const GONE_DEVICE = "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a";
const GONE_ENTRY = "01JAF6T4KQ5M8W2X9Y3Z7B1C0D";

/** The dashboard, with about everything in it that can go wrong quietly. */
function dashboard(name: (path: string) => string) {
  const perform = (action: string, target?: object) => ({
    action: "perform-action",
    perform_action: action,
    ...(target && { target }),
  });

  return {
    views: [
      {
        path: "home",
        title: "Home",
        theme: "Midnight",
        cards: [
          { type: "area", area: "garage" },
          {
            type: "button",
            icon: "mdi:snow-man",
            tap_action: perform("light.turn_on", {
              device_id: GONE_DEVICE,
              floor_id: "attic_floor",
              label_id: "winter",
            }),
          },
          { type: "button", tap_action: perform("script.good_night") },
          {
            type: "button",
            tap_action: {
              action: "navigate",
              navigation_path: "/lovelace/garden",
            },
          },
          {
            type: "entity",
            entity: "light.hallway_light",
            attribute: "Brightness",
          },
          {
            type: "tile",
            entity: "light.hallway_light",
            visibility: [
              {
                condition: "state",
                entity: "binary_sensor.front_door",
                state: "On",
              },
            ],
          },
          {
            type: "tile",
            entity: "light.hallway_light",
            visibility: [{ condition: "user", users: [GONE_USER] }],
          },
        ],
      },
    ],
  };
}

export default async function setUpBroken(): Promise<void> {
  const { name } = names(LANGUAGE);
  checkEmojiFont();
  startContainer(LANGUAGE, [join(here, "seed-broken")]);
  const tokens = await onboard(LANGUAGE);
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ tokens }, null, 2));
  const connection = await connect(tokens.access_token);

  await waitFor("Home Assistant to finish starting", async () => {
    const config = await connection.call("get_config");
    return config.state === "RUNNING" ? true : undefined;
  });
  await setUpOwner(connection, tokens.access_token);
  await nameAutomationsAfterTheirId(connection);
  for (const entityId of NAMED) {
    await connection.call("config/entity_registry/update", {
      entity_id: entityId,
      name: name(entityId),
    });
  }

  // The seed has an empty default dashboard. Home Assistant lists it under its
  // name in the language of the home. Without that, Spook has only the English
  // name for it.
  await connection.call("lovelace/config/save", {
    url_path: "lovelace",
    config: dashboard(name),
  });
  // The icons have a dashboard to themselves: in a home this new, the address
  // of the default one leads to the overview Home Assistant makes itself.
  await connection.call("lovelace/dashboards/create", {
    url_path: "icons-home",
    title: name("dashboard.title"),
    icon: "my:sail-boat",
    mode: "storage",
    show_in_sidebar: true,
    require_admin: false,
  });
  await connection.call("lovelace/config/save", {
    url_path: "icons-home",
    config: { views: iconViews(name) },
  });
  await connection.call("lovelace/resources/create", {
    res_type: "module",
    url: "/local/old-card.js",
  });

  // Helpers of things that are gone.
  const source = "sensor.old_energy_meter";
  await add(tokens, "utility_meter", {
    name: name("broken.utility_meter"),
    source,
    cycle: "monthly",
    offset: 0,
    tariffs: [],
    net_consumption: false,
    delta_values: false,
    periodically_resetting: true,
  });
  await add(tokens, "integration", {
    name: name("broken.integration"),
    source: "sensor.old_boiler_power",
    method: "trapezoidal",
    unit_time: "h",
    round: 2,
  });
  await add(
    tokens,
    "trend",
    {
      name: name("broken.trend"),
      entity_id: "sensor.old_outdoor_temperature",
    },
    { invert: true },
  );
  await add(tokens, "min_max", {
    name: name("broken.min_max"),
    entity_ids: ["sensor.living_room_thermometer", "sensor.old_thermometer"],
    type: "max",
    round_digits: 1,
  });
  const lantern = await add(tokens, "switch_as_x", {
    entity_id: "switch.garden_lantern",
    invert: false,
    target_domain: "light",
  });
  // It is called after the switch, which has no name as it is gone.
  await connection.call("config_entries/update", {
    entry_id: lantern,
    title: name("broken.switch_as_x"),
  });
  await add(
    tokens,
    "group",
    { next_step_id: "light" },
    {
      name: name("broken.group"),
      entities: ["light.hallway_light", "light.old_lamp"],
      hide_members: false,
      all: false,
    },
  );

  // How far somebody is from an office that closed, with a gym to pass by
  // that closed as well. They moved out too.
  // The repair names the office by its entity ID, so that is the same in
  // every language: made out of the first name, and it stays when the name
  // changes.
  const places = [
    { id: "office", title: name("broken.office"), latitude: 52.36 },
    { id: "gym", title: name("zone.gym"), latitude: 52.38 },
  ];
  const zones = [];
  for (const { id, title, latitude } of places) {
    const zone = await connection.call("zone/create", {
      name: id,
      icon: "mdi:map-marker",
      latitude,
      longitude: 4.9,
      radius: 100,
    });
    await connection.call("zone/update", { zone_id: zone.id, name: title });
    zones.push(zone.id);
  }
  await add(tokens, "proximity", {
    zone: "zone.office",
    ignored_zones: ["zone.gym"],
    tracked_entities: ["person.roommate"],
    tolerance: 1,
  });
  for (const zone of zones) {
    await connection.call("zone/delete", { zone_id: zone });
  }

  // A voice assistant that speaks with a voice that is gone.
  await connection.call("assist_pipeline/pipeline/create", {
    name: name("broken.pipeline"),
    language: LANGUAGE,
    conversation_engine: "conversation.home_assistant",
    conversation_language: LANGUAGE,
    stt_engine: null,
    stt_language: null,
    tts_engine: "tts.old_voice",
    tts_language: LANGUAGE,
    tts_voice: null,
    wake_word_entity: null,
    wake_word_id: null,
  });

  // An MCP server that hands out Home Assistant's tools, and not Spook's.
  const server = await add(tokens, "mcp_server", {});
  await setOptions(tokens, server, {
    all_llm_apis: false,
    llm_hass_api: ["homeassistant"],
    require_admin: true,
    read_only: false,
  });

  // The boat on the dashboard is on its entity too.
  await connection.call("config/entity_registry/update", {
    entity_id: "switch.sailing",
    icon: "my:sail-boat",
  });

  // Solar panels with a forecast of an integration that is gone.
  await connection.call("energy/save_prefs", {
    energy_sources: [
      {
        type: "solar",
        stat_energy_from: "sensor.solar_energy",
        config_entry_solar_forecast: [GONE_ENTRY],
      },
    ],
  });

  // Tried once, and never used since. Spook keeps when it first saw one, and
  // says nothing about it for a week.
  const aWhileAgo = new Date(Date.now() - 40 * 86_400_000).toISOString();
  writeStorage("spook.happiness_lasts", {
    unused_custom_integrations: { old_weather_station: aWhileAgo },
  });

  await addSpook(tokens.access_token);
  await waitForRepairs(connection, REPAIRS);
  await ignoreOthers(connection);
  connection.close();
}

// What the home is broken for: the shots wait until Spook found them all.
const REPAIRS = [
  "group_unknown_members",
  "alert_unknown_entity_references",
  "alert_unknown_notifiers",
  "automation_limited_template_functions",
  "automation_never_true_templates",
  "automation_state_compared_with_number",
  "automation_state_used_as_number",
  "automation_unknown_attribute_references",
  "automation_unknown_condition_references",
  "automation_unknown_config_entry_references",
  "automation_unknown_floor_references",
  "automation_unknown_icons",
  "automation_unknown_label_references",
  "automation_unknown_service_references",
  "automation_unknown_state_references",
  "automation_unknown_template_functions",
  "automation_unknown_template_variables",
  "automation_unknown_trigger_id_references",
  "automation_unknown_trigger_references",
  "automation_unknown_user_references",
  "automation_wrong_domain_targets",
  "energy_unknown_solar_forecasts",
  "homekit_unknown_entity_references_yaml",
  "lovelace_missing_resources",
  "lovelace_public_www_files",
  "lovelace_unknown_area_references",
  "lovelace_unknown_attribute_references",
  "lovelace_unknown_device_references",
  "lovelace_unknown_floor_references",
  "lovelace_unknown_icons",
  "lovelace_unknown_label_references",
  "lovelace_unknown_service_references",
  "lovelace_unknown_state_references",
  "lovelace_unknown_theme_references",
  "lovelace_unknown_user_references",
  "lovelace_unknown_view_references",
  "min_max_unknown_sources",
  "notify_unknown_group_members",
  "proximity_unknown_ignored_zones",
  "proximity_unknown_tracked_entities",
  "proximity_unknown_zone",
  "spook_tools_not_selected",
  "template_unknown_entity_references_yaml",
  "unknown_customized_entities",
  "unknown_engines",
  "unknown_helper_source_references",
  "unknown_yaml_helper_sources",
  "unused_custom_integrations_by_hand",
];

export function readBrokenState(): { tokens: Tokens } {
  return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
}
