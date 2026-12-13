/**
 * The everyday home: a Home Assistant that is doing fine, for the shots of
 * Spook's panel and of what Spook brings to dashboards and to helpers.
 *
 * It is the house of the X-ray home, its stand-ins included, with
 * seed-everyday/ on top. Without the week of history X-ray needs, so it can
 * start at any minute of the hour.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  add,
  addSpook,
  checkEmojiFont,
  connect,
  deleteTheRoomsOfOnboarding,
  ignoreOthers,
  nameAutomationsAfterTheirId,
  nameTheShoppingList,
  LANGUAGE,
  onboard,
  setOptions,
  setUpOwner,
  startContainer,
  TIME_ZONE,
  waitFor,
  waitForRepairs,
  writeStorage,
  type Tokens,
} from "./home-assistant";
import { areaIds, names } from "./names";

const here = dirname(fileURLToPath(import.meta.url));

// Handed from the setup to the screenshots, never committed.
const STATE_FILE = join(here, ".state", "everyday.json");

// The thermostat, and its setpoint as a sensor of its own.
const LIVING_ROOM = "climate.living_room_thermostat";
export const SETPOINT = {
  attribute: "temperature",
  device_class: "temperature",
  state_class: "measurement",
  unit_of_measurement: "°C",
};

type Connection = Awaited<ReturnType<typeof connect>>;

export interface EverydayState {
  tokens: Tokens;
  // The device of the air filter task, for the shot of its page.
  airFilter: string;
}

/**
 * Give the one entity of a domain that an entry made an ID of our own. Home
 * Assistant made one out of its name, which is in the language of the run.
 */
async function giveId(
  connection: Connection,
  entry: string,
  entityId: string,
): Promise<void> {
  const found = await waitFor(entityId, async () => {
    const entities: { entity_id: string; config_entry_id: string }[] =
      await connection.call("config/entity_registry/list");
    return entities.find(
      (entity) =>
        entity.config_entry_id === entry &&
        entity.entity_id.startsWith(`${entityId.split(".")[0]}.`),
    );
  });
  if (found.entity_id !== entityId) {
    await connection.call("config/entity_registry/update", {
      entity_id: found.entity_id,
      new_entity_id: entityId,
    });
  }
}

/**
 * A day from today, as Home Assistant writes one. Today is the one in the
 * time zone of the home: around midnight that is not the one in UTC.
 */
export function dayFromNow(days: number): string {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: TIME_ZONE });
  const day = new Date(today);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export default async function setUpEveryday(): Promise<void> {
  const { name } = names(LANGUAGE);
  checkEmojiFont();
  startContainer(LANGUAGE, [
    join(here, "seed-xray"),
    join(here, "seed-everyday"),
  ]);
  const tokens = await onboard(LANGUAGE);
  const connection = await connect(tokens.access_token);
  const act = (domain: string, service: string, data: object) =>
    connection.call("call_service", { domain, service, service_data: data });

  await waitFor("Home Assistant to finish starting", async () => {
    const config = await connection.call("get_config");
    return config.state === "RUNNING" ? true : undefined;
  });
  await deleteTheRoomsOfOnboarding(connection, areaIds("xray.area"));
  await setUpOwner(connection, tokens.access_token);

  // The networks with their devices, and a hub that does not answer.
  for (const handler of [
    "zha",
    "unifi",
    "hue",
    "zwave_js",
    "screenshots_hub",
    "screenshots_cameras",
  ]) {
    await add(tokens, handler);
  }

  await act("input_datetime", "set_datetime", {
    entity_id: "input_datetime.departure",
    datetime: `${dayFromNow(3)} 18:45:00`,
  });
  // Three of the four lamps in the living room stay on.
  await waitFor("the lamps", async () => {
    const states: { entity_id: string }[] = await connection.call("get_states");
    return states.some(({ entity_id }) => entity_id === "light.light_strip")
      ? true
      : undefined;
  });
  await act("light", "turn_off", { entity_id: "light.light_strip" });

  await nameAutomationsAfterTheirId(connection);
  await nameTheShoppingList(connection, LANGUAGE);

  // The sensor of the bedroom window fell silent two days ago. Spook's card
  // only shows a device after a day, and keeps since when over a restart, so
  // this home has that written down already.
  const bedroomWindow = await waitFor("the bedroom window", async () => {
    const found: { unique_id: string; device_id: string }[] =
      await connection.call("config/entity_registry/list");
    return found.find(({ unique_id }) => unique_id === "bedroom_window_battery")
      ?.device_id;
  });
  writeStorage("spook.device_availability", {
    seen: [bedroomWindow],
    gone: { [bedroomWindow]: `${dayFromNow(-2)}T08:12:00+00:00` },
  });

  await addSpook(tokens.access_token);

  // Spook's helpers, each with something to show.
  const count = await add(tokens, "spook_count", {
    name: name("everyday.living_room_lights_on"),
    target: { area_id: ["living_room"] },
    domains: ["light"],
    rule: "state",
    states: ["on"],
  });
  await giveId(connection, count, "sensor.lights_on");
  const copy = await add(tokens, "spook_read_only", {
    name: name("everyday.front_door"),
    entity_id: "lock.front_door",
  });
  await giveId(connection, copy, "binary_sensor.front_door_lock_copy");
  const task = await add(tokens, "spook_recurring_task", {
    name: name("everyday.air_filter"),
    interval: 90,
    repeat: "after_done",
    last_done: dayFromNow(-30),
  });

  await giveId(
    connection,
    await add(
      tokens,
      "spook_attribute_as_sensor",
      { name: name("everyday.setpoint"), entity_id: LIVING_ROOM },
      SETPOINT,
    ),
    "sensor.living_room_setpoint",
  );
  // Somebody turns the heating up, for something to see in its history.
  for (const temperature of [19, 20, 20.5, 21.5]) {
    await act("climate", "set_temperature", {
      entity_id: LIVING_ROOM,
      temperature,
    });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }

  // Home Assistant's MCP server, with Spook's tools next to its own.
  const server = await add(tokens, "mcp_server", {});
  await setOptions(tokens, server, {
    all_llm_apis: false,
    llm_hass_api: ["homeassistant", "spook"],
    require_admin: true,
    read_only: false,
  });

  // The camera wall, the way somebody adds one.
  await connection.call("lovelace/dashboards/create", {
    url_path: "camera-wall",
    title: name("everyday.cameras"),
    icon: "mdi:cctv",
    mode: "storage",
    show_in_sidebar: true,
    require_admin: false,
  });
  await connection.call("lovelace/config/save", {
    url_path: "camera-wall",
    config: { strategy: { type: "custom:spook-camera-wall" } },
  });

  // An automation somebody snoozed until tomorrow.
  await act("automation", "snooze", {
    entity_id: "automation.morning_routine",
    duration: { hours: 20 },
  });

  // A dashboard says an integration failed a minute after it did, instead of
  // the quarter of an hour somebody setting one up gets.
  let spookFeels = false;
  await connection.subscribe("spook/happiness/subscribe", (event) => {
    spookFeels = Boolean(event.happiness);
  });
  await connection.call("spook/settings/update", {
    failed_integrations_after_minutes: 1,
  });

  // Every check has to look once, and no new entity may come in for a minute,
  // before Spook says how it feels. Its cards show nothing until then. And it
  // calls no device gone in its first five minutes.
  let deviceGone = false;
  await connection.subscribe("spook/unavailable_devices/subscribe", (event) => {
    deviceGone = event.devices?.length > 0;
  });
  await waitForRepairs(connection, ["automation_unknown_entity_references"]);
  await waitFor(
    "Spook to get to know the home",
    async () => (spookFeels && deviceGone ? true : undefined),
    480_000,
  );
  await ignoreOthers(connection);
  // Spook's hello to somebody new. This home has had Spook for a while.
  await connection.call("repairs/ignore_issue", {
    domain: "spook",
    issue_id: "welcome",
    ignore: true,
  });
  await act("persistent_notification", "dismiss_all", {});

  const devices: { id: string; config_entries: string[] }[] =
    await connection.call("config/device_registry/list");
  const airFilter = devices.find((device) =>
    device.config_entries.includes(task),
  )!.id;
  connection.close();

  mkdirSync(dirname(STATE_FILE), { recursive: true });
  const state: EverydayState = { tokens, airFilter };
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

export function readEverydayState(): EverydayState {
  return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
}
