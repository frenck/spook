/**
 * The X-ray home: a Home Assistant of its own for the X-ray screenshots,
 * set up from seed-xray/ instead of seed/.
 *
 * Its own, because X-ray shows the whole home. Its devices, rooms and energy
 * settings would show up in the other shots, and the broken config of the
 * other home would show up in these. English only: the website shows an
 * X-ray shot in English in every language.
 *
 * The devices come from the stand-ins in seed-xray/custom_components, which
 * hold their networks the way Spook's own readers read them. Everything
 * from there on is Spook's own code: the pictures show what X-ray makes of
 * this home, the way it would of any.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addSpook,
  checkEmojiFont,
  connect,
  ignoreOthers,
  onboard,
  post,
  startContainer,
  waitFor,
  waitForRepairs,
  type Tokens,
} from "./home-assistant";

const here = dirname(fileURLToPath(import.meta.url));

const SEED = join(here, "seed-xray");

// Handed from the setup to the screenshots, never committed.
const STATE_FILE = join(here, ".state", "xray.json");

// What the energy settings count, the way somebody set them up: where the
// energy comes from, and the devices on the energy dashboard, by the unique
// ID the stand-ins give their sensors. The dishwasher and the oven are part
// of the kitchen group, a meter in the meter cupboard. The coffee machine
// and the hallway plug measure, and are left out.
const COUNTED = [
  "heat_pump_meter",
  "kitchen_group",
  "fridge_plug",
  "washing_machine_plug",
  "tv_plug",
  "heater_plug",
  "homelab_plug",
  "freezer_plug",
];
const PARTS_OF_THE_KITCHEN_GROUP = ["oven", "dishwasher"];

/**
 * The energy settings, with the entity IDs Home Assistant gave the sensors.
 * It names an entity after its room too, so those are looked up rather
 * than written out.
 */
function energySettings(entityOf: (uniqueId: string) => string) {
  const device = (name: string) => ({
    stat_consumption: entityOf(`${name}_energy`),
    stat_rate: entityOf(`${name}_power`),
  });
  return {
    energy_sources: [
      {
        type: "grid",
        stat_energy_from: entityOf("p1_meter_energy"),
        power_config: { stat_rate: entityOf("p1_meter_power") },
      },
      {
        type: "solar",
        stat_energy_from: entityOf("inverter_energy"),
        stat_rate: entityOf("inverter_power"),
      },
    ],
    device_consumption: [
      ...COUNTED.map(device),
      ...PARTS_OF_THE_KITCHEN_GROUP.map((name) => ({
        ...device(name),
        included_in_stat: entityOf("kitchen_group_energy"),
      })),
    ],
  };
}

// The automations of the seed, each in its room, the way somebody would
// sort them.
const AUTOMATION_ROOMS = {
  "automation.movie_night": "living_room",
  "automation.coffee_in_the_morning": "kitchen",
};

export async function setUpXray(language: string): Promise<void> {
  checkEmojiFont();
  startContainer(language, SEED);
  const tokens = await onboard(language);
  const connection = await connect(tokens.access_token);

  await waitFor("Home Assistant to finish starting", async () => {
    const config = await connection.call("get_config");
    return config.state === "RUNNING" ? true : undefined;
  });

  // The networks, added the way a user adds them: through their setup flow.
  for (const handler of ["zha", "unifi"]) {
    const flow = await post(
      "/api/config/config_entries/flow",
      { handler, show_advanced_options: false },
      tokens.access_token,
    );
    if (flow.type !== "create_entry") {
      throw new Error(`${handler} did not set up: ${JSON.stringify(flow)}`);
    }
  }
  // Every sensor the energy settings name, by the stand-ins' unique IDs.
  const wanted = [
    ...COUNTED,
    ...PARTS_OF_THE_KITCHEN_GROUP,
    "p1_meter",
    "inverter",
  ].flatMap((name) => [`${name}_energy`, `${name}_power`]);
  const registered = await waitFor("the devices of the home", async () => {
    const entries: { unique_id: string; entity_id: string }[] =
      await connection.call("config/entity_registry/list");
    const found = new Map(
      entries.map((entry) => [entry.unique_id, entry.entity_id]),
    );
    return wanted.every((uniqueId) => found.has(uniqueId)) ? found : undefined;
  });
  const entityOf = (uniqueId: string) => registered.get(uniqueId)!;

  for (const [entityId, areaId] of Object.entries(AUTOMATION_ROOMS)) {
    await connection.call("config/entity_registry/update", {
      entity_id: entityId,
      area_id: areaId,
    });
  }
  await connection.call("energy/save_prefs", energySettings(entityOf));

  await addSpook(tokens.access_token);
  // The repairs of the example blueprints too, or they could come after
  // leaveOutWhatIsNotThisHome() looked, and end up in the pictures.
  await waitForRepairs(connection, [
    "automation_unknown_entity_references",
    "unknown_area_sensors_temperature",
    "unused_blueprints",
  ]);
  await ignoreOthers(connection);
  await leaveOutWhatIsNotThisHome(connection);
  await connection.call("call_service", {
    domain: "persistent_notification",
    service: "dismiss_all",
  });
  connection.close();

  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ tokens }, null, 2));
}

/**
 * The blueprints every new Home Assistant comes with, by `domain:path`, the
 * way Spook files its unused blueprint repairs. Nothing in this home uses
 * them. Named one by one: when Home Assistant ships another one, the run
 * stops and says so, instead of hiding it.
 */
const EXAMPLE_BLUEPRINTS = [
  "automation:homeassistant/motion_light.yaml",
  "automation:homeassistant/notify_leaving_zone.yaml",
  "script:homeassistant/confirmable_notification.yaml",
  "template:homeassistant/inverted_binary_sensor.yaml",
];

/**
 * Leave out of the pictures what is not about this home: Spook's repairs of
 * Home Assistant's example blueprints, and Spook's device for Home Assistant
 * Cloud. This home is not signed in to Home Assistant Cloud, so the switches
 * of that device are unavailable, and X-ray counts it as a device it cannot
 * reach. That is a false alarm of X-ray itself, to be fixed on its own; the
 * device is disabled here so it stays out of the pictures until then.
 */
async function leaveOutWhatIsNotThisHome(
  connection: Awaited<ReturnType<typeof connect>>,
): Promise<void> {
  const { issues } = await connection.call("repairs/list_issues");
  for (const issue of issues) {
    if (
      issue.domain !== "spook" ||
      issue.translation_key !== "unused_blueprints"
    ) {
      continue;
    }

    // The issue ID may carry a fingerprint after the blueprint.
    const example = EXAMPLE_BLUEPRINTS.find((blueprint) => {
      const issueId = `unused_blueprints_${blueprint}`;
      return (
        issue.issue_id === issueId || issue.issue_id.startsWith(`${issueId}_`)
      );
    });
    if (!example) {
      throw new Error(
        `Spook says a blueprint is unused that is no example of Home Assistant: ${issue.issue_id}`,
      );
    }

    await connection.call("repairs/ignore_issue", {
      domain: issue.domain,
      issue_id: issue.issue_id,
      ignore: true,
    });
  }

  const devices: { id: string; identifiers: [string, string][] }[] =
    await connection.call("config/device_registry/list");
  const cloud = devices.find((device) =>
    device.identifiers.some(
      ([domain, id]) => domain === "spook" && id === "cloud",
    ),
  );
  if (!cloud) {
    throw new Error("Spook's device for Home Assistant Cloud is not there");
  }

  await connection.call("config/device_registry/update", {
    device_id: cloud.id,
    disabled_by: "user",
  });
}

export function readXrayState(): { tokens: Tokens } {
  return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
}
