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
 *
 * Today and Always on read the recorder's statistics of the last week. Those
 * are imported, from xray-history.ts, and only for the hours before the one
 * the home started in: the recorder never compiles those. The run is over
 * before the next full hour, when it would compile one next to them, see
 * waitForAFreshHour().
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
import {
  METERS,
  SHOT_HOUR,
  SOURCES,
  type Hour,
  type Meter,
} from "./xray-history";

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

// The devices the shots open on their own page, by name.
const DEVICE_SHOTS = {
  washingMachine: "Washing machine plug",
  homelab: "Homelab plug",
  hueBridge: "Hue Bridge",
  shedDoorSensor: "Shed door sensor",
  livingRoomClimate: "Living room climate",
  mailboxSensor: "Mailbox sensor",
  hallwayAccessPoint: "Hallway access point",
  television: "Television",
};

export interface XrayState {
  tokens: Tokens;
  // The time zone of the home, for the browser to read the clock in.
  timeZone: string;
  // Device IDs, by the keys of DEVICE_SHOTS.
  devices: Record<keyof typeof DEVICE_SHOTS, string>;
  // When the hour the home started in ends, as a timestamp.
  hourEnds: number;
}

const HOUR = 3_600_000;

// How long a run takes at most, setup and shots. A run must be over before
// the next full hour: see waitForAFreshHour().
const RUN_TAKES = 15 * 60_000;

/**
 * Wait for a fresh hour when this one ends before a run would. At the next
 * full hour the recorder compiles the hour that just ended, right next to
 * the imported ones: it runs into the import and drops that hour for every
 * statistic, and the hours after it start their sum at 0.
 */
async function waitForAFreshHour(): Promise<void> {
  const nextHour = Math.ceil(Date.now() / HOUR) * HOUR;
  if (nextHour - Date.now() > RUN_TAKES) {
    return;
  }

  const until = new Date(nextHour + 30_000);
  const minutes = Math.ceil((until.getTime() - Date.now()) / 60_000);
  console.log(
    `👻 X-ray: the recorder compiles the hour at ${until.toISOString().slice(11, 16)} UTC, ` +
      `right next to the statistics this run imports. Waiting until then, ${minutes} minutes, ` +
      "so the pictures are not taken while it does.",
  );
  await new Promise((resolve) =>
    setTimeout(resolve, until.getTime() - Date.now()),
  );
}

/**
 * Stop when the hour the home started in is over. The recorder compiled it
 * then, on top of the import, and the energy numbers are off: a run that
 * took longer than RUN_TAKES, like one with a slow image pull.
 */
export function checkStillInTheHour(hourEnds: number): void {
  if (Date.now() < hourEnds) {
    return;
  }

  throw new Error(
    `The hour of the X-ray home ended at ${new Date(hourEnds).toISOString().slice(11, 16)} UTC, ` +
      "and with it the statistics this run imported are off. Run it again.",
  );
}

/**
 * The time zone in which it is a little after one in the afternoon now, as
 * a whole number of hours from UTC. In the Etc zones the sign is turned
 * around: Etc/GMT-2 is two hours ahead of UTC.
 */
function zoneOfTheShots(): { timeZone: string; offset: number } {
  let offset = SHOT_HOUR - new Date().getUTCHours();
  if (offset > 14) offset -= 24;
  if (offset < -12) offset += 24;
  if (offset === 0) return { timeZone: "UTC", offset };
  return {
    timeZone: `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`,
    offset,
  };
}

export async function setUpXray(language: string): Promise<void> {
  checkEmojiFont();
  await waitForAFreshHour();
  const { timeZone, offset } = zoneOfTheShots();
  // The hour the home starts in: the import stops right before it.
  const startHour = Math.floor(Date.now() / HOUR) * HOUR;
  startContainer(language, SEED);
  const tokens = await onboard(language);
  const connection = await connect(tokens.access_token);

  await waitFor("Home Assistant to finish starting", async () => {
    const config = await connection.call("get_config");
    return config.state === "RUNNING" ? true : undefined;
  });

  // The networks, added the way a user adds them: through their setup flow.
  for (const handler of ["zha", "unifi", "hue", "zwave_js"]) {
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
  await connection.call("config/core/update", { time_zone: timeZone });
  await importHistory(connection, entityOf, startHour, offset);

  await addSpook(tokens.access_token);
  await waitForRepairs(connection, [
    "automation_unknown_entity_references",
    "unknown_area_sensors_temperature",
  ]);
  await ignoreOthers(connection);
  await leaveOutWhatIsNotThisHome(connection);
  const devices = await devicesOfTheShots(connection);
  await connection.call("spook/xray/always_on_meant", {
    device_id: await deviceNamed(connection, "Fridge plug"),
    meant: true,
  });
  await checkTheStory(connection, entityOf);
  await connection.call("call_service", {
    domain: "persistent_notification",
    service: "dismiss_all",
  });
  connection.close();
  await checkTheLog(tokens.access_token);
  checkStillInTheHour(startHour + HOUR);

  mkdirSync(dirname(STATE_FILE), { recursive: true });
  const state: XrayState = {
    tokens,
    timeZone,
    devices,
    hourEnds: startHour + HOUR,
  };
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

type Connection = Awaited<ReturnType<typeof connect>>;

/**
 * Import the hours of xray-history.ts, from nine days back up to the hour
 * the home started in. Always on needs its week to start before the first
 * of its seven days, or it calls a meter too new.
 */
async function importHistory(
  connection: Connection,
  entityOf: (uniqueId: string) => string,
  startHour: number,
  offset: number,
): Promise<void> {
  const today = Math.floor((startHour + offset * HOUR) / (24 * HOUR));
  const hours: { start: string; at: Hour }[] = [];
  for (
    let start = startHour - 9 * 24 * HOUR;
    start < startHour;
    start += HOUR
  ) {
    const local = start + offset * HOUR;
    hours.push({
      start: new Date(start).toISOString(),
      at: {
        day: today - Math.floor(local / (24 * HOUR)),
        hour: new Date(local).getUTCHours(),
      },
    });
  }

  const before = (at: Hour, stopped: Hour | undefined) =>
    !stopped ||
    at.day > stopped.day ||
    (at.day === stopped.day && at.hour < stopped.hour);

  for (const meter of [...METERS, ...SOURCES] as Meter[]) {
    const rows = hours.filter(({ at }) => before(at, meter.stopped));

    let sum = 0;
    await importRows(
      connection,
      entityOf(`${meter.name}_energy`),
      "energy",
      "kWh",
      rows.map(({ start, at }) => {
        sum += meter.watts(at) / 1000;
        return { start, sum: Math.round(sum * 1000) / 1000 };
      }),
    );
    await importRows(
      connection,
      entityOf(`${meter.name}_power`),
      "power",
      "W",
      rows.map(({ start, at }) => {
        const mean = meter.watts(at);
        return { start, mean, min: mean, max: meter.highest?.(at) ?? mean };
      }),
    );
  }
}

async function importRows(
  connection: Connection,
  statisticId: string,
  unitClass: "energy" | "power",
  unit: string,
  stats: object[],
): Promise<void> {
  const energy = unitClass === "energy";
  await connection.call("recorder/import_statistics", {
    metadata: {
      statistic_id: statisticId,
      source: "recorder",
      name: null,
      has_sum: energy,
      has_mean: !energy,
      // 0 is no mean, 1 the arithmetic mean.
      mean_type: energy ? 0 : 1,
      unit_class: unitClass,
      unit_of_measurement: unit,
    },
    stats,
  });
}

async function deviceNamed(
  connection: Connection,
  name: string,
): Promise<string> {
  const devices: {
    id: string;
    name: string;
    identifiers: [string, string][];
  }[] = await connection.call("config/device_registry/list");
  // The Hue Bridge is two devices, one per network that knows it: the one
  // of the bridge's own network has the lamps behind it.
  const device =
    devices.find(
      (device) =>
        device.name === name &&
        device.identifiers.some(([domain]) => domain === "hue"),
    ) ?? devices.find((device) => device.name === name);
  if (!device) {
    throw new Error(`The X-ray home has no device named ${name}`);
  }
  return device.id;
}

async function devicesOfTheShots(
  connection: Connection,
): Promise<XrayState["devices"]> {
  const devices = {} as XrayState["devices"];
  for (const [key, name] of Object.entries(DEVICE_SHOTS)) {
    devices[key as keyof typeof DEVICE_SHOTS] = await deviceNamed(
      connection,
      name,
    );
  }
  return devices;
}

/**
 * Stop the run when Spook does not tell what the alt texts say: a run that
 * shoots a wrong picture is worse than a run that fails. Asked until it
 * holds, as Spook reads the statistics a moment after it starts.
 */
async function checkTheStory(
  connection: Connection,
  entityOf: (uniqueId: string) => string,
): Promise<void> {
  let wrong: string[] = [];
  try {
    await waitFor(
      "Spook to tell the story of the X-ray home",
      async () => {
        const alwaysOn = await connection.call("spook/xray/always_on");
        const today = await connection.call("spook/xray/energy_today");
        wrong = [];

        if (typeof alwaysOn.home?.watts !== "number") {
          wrong.push(
            `the home has no always on: ${JSON.stringify(alwaysOn.home)}`,
          );
        }
        const heatPump = alwaysOn.without_number?.find(
          (meter: { statistic: string }) =>
            meter.statistic === entityOf("heat_pump_meter_energy"),
        );
        if (heatPump?.reason !== "unsteady") {
          wrong.push(
            `the heat pump meter is not unsteady: ${JSON.stringify(heatPump)}`,
          );
        }
        const withoutToday = Object.entries(today.meters ?? {})
          .filter(([, meter]) => (meter as { kwh: number | null }).kwh === null)
          .map(([statistic]) => statistic);
        if (withoutToday.join() !== entityOf("dishwasher_energy")) {
          wrong.push(
            `meters without statistics today: ${withoutToday.join(", ") || "none"}`,
          );
        }

        wrong.push(...(await whatTheNetworksSay(connection, entityOf)));
        return wrong.length ? undefined : true;
      },
      60_000,
    );
  } catch {
    throw new Error(`The X-ray home tells another story: ${wrong.join("; ")}`);
  }
}

interface Link {
  from: string | null;
  to: string | null;
  source: string;
  known_from: string;
  strength: string;
  uses: boolean;
}

/**
 * Return what the networks of the home say that the pictures do not, or
 * nothing when they all say it: what the energy now adds up from, the
 * bedside lamp gone from the Hue Bridge, the shed door sensor's last message
 * tried through both Z-Wave plugs and broken between them, ten lamps on the
 * bridge, the devices without a room on Zigbee and Hue only, four devices
 * not reachable, the mailbox sensor's four hops home, and one phone without
 * a device on the Hallway access point.
 */
async function whatTheNetworksSay(
  connection: Connection,
  entityOf: (uniqueId: string) => string,
): Promise<string[]> {
  const wrong: string[] = [];
  const states: { entity_id: string; state: string }[] =
    await connection.call("get_states");
  const stateOf = (entityId: string) =>
    states.find((state) => state.entity_id === entityId)?.state;
  const devices: {
    id: string;
    name: string;
    area_id: string | null;
    via_device_id: string | null;
    config_entries: string[];
    disabled_by: string | null;
    entry_type: string | null;
  }[] = await connection.call("config/device_registry/list");
  const named = (name: string) =>
    devices.find((device) => device.name === name)?.id;
  const found: {
    links: Link[];
    signals: { device: string; status: string | null }[];
    sources: { domain?: string; problem: string | null }[];
  } = await connection.call("spook/xray/links");

  for (const [uniqueId, watts] of [
    ["p1_meter_power", "1860"],
    ["inverter_power", "1520"],
  ]) {
    if (stateOf(entityOf(uniqueId)) !== watts) {
      wrong.push(`${uniqueId} is not at ${watts} W`);
    }
  }

  const unread = found.sources.filter((source) => source.problem !== null);
  if (unread.length) {
    wrong.push(`networks Spook cannot read: ${JSON.stringify(unread)}`);
  }

  const bedsideLamp = named("Bedside lamp");
  const bedsideWord = found.signals.find(
    (signal) => signal.device === bedsideLamp,
  )?.status;
  if (bedsideWord !== "unreachable") {
    wrong.push(`the bedside lamp is not gone from the bridge: ${bedsideWord}`);
  }

  const tried = found.links.filter(
    (link) => link.source === "zwave_js" && link.known_from === "tried",
  );
  const broken = tried.filter((link) => link.strength === "none");
  if (
    tried.length !== 3 ||
    broken.length !== 1 ||
    broken[0].from !== named("Garden plug") ||
    broken[0].to !== named("Basement plug")
  ) {
    wrong.push(
      `the shed door sensor's last message is not tried and broken at the second hop: ${JSON.stringify(tried)}`,
    );
  }

  // The Hue Bridge is two devices, one per network that knows it: X-ray
  // makes them one thing by their MAC address.
  const bridges = devices
    .filter((device) => device.name === "Hue Bridge")
    .map((device) => device.id);
  const onTheBridge = devices.filter((device) =>
    bridges.includes(device.via_device_id ?? ""),
  );
  if (onTheBridge.length !== 10) {
    wrong.push(`lamps on the Hue Bridge: ${onTheBridge.length}`);
  }

  const entries: { entry_id: string; domain: string }[] =
    await connection.call("config_entries/get");
  const domainOf = new Map(
    entries.map((entry) => [entry.entry_id, entry.domain]),
  );
  const withoutARoom = new Set(
    devices
      .filter(
        (device) =>
          device.area_id === null &&
          !device.disabled_by &&
          device.entry_type !== "service",
      )
      .flatMap((device) =>
        device.config_entries.map((entryId) => domainOf.get(entryId)),
      ),
  );
  if ([...withoutARoom].sort().join() !== "hue,zha") {
    wrong.push(
      `devices without a room come from: ${[...withoutARoom].sort().join(", ")}`,
    );
  }

  const overview: { counts: { unavailable: number } } = await connection.call(
    "spook/xray/overview",
  );
  if (overview.counts.unavailable !== 4) {
    wrong.push(`devices not reachable: ${overview.counts.unavailable}`);
  }

  // The mailbox sensor's way home, hop by hop, as Zigbee measured it.
  const nameOf = new Map(devices.map((device) => [device.id, device.name]));
  const mailboxWay = ["Mailbox sensor"];
  let stop = named("Mailbox sensor");
  while (stop && mailboxWay.length < 10) {
    const from = stop;
    stop =
      found.links.find(
        (link) => link.source === "zha" && link.uses && link.from === from,
      )?.to ?? undefined;
    if (stop) {
      mailboxWay.push(nameOf.get(stop) ?? stop);
    }
  }
  const mailboxShould = [
    "Mailbox sensor",
    "Shed plug",
    "Washing machine plug",
    "Fridge plug",
    "Zigbee coordinator",
  ];
  if (mailboxWay.join() !== mailboxShould.join()) {
    wrong.push(`the mailbox sensor's way home: ${mailboxWay.join(", ")}`);
  }

  const connections: {
    devices: { id: string; clients_without_device: number | null }[];
  } = await connection.call("spook/xray/connections");
  const accessPoint = connections.devices.find(
    (device) => device.id === named("Hallway access point"),
  );
  if (accessPoint?.clients_without_device !== 1) {
    wrong.push(
      `clients without a device on the Hallway access point: ${accessPoint?.clients_without_device}`,
    );
  }

  return wrong;
}

/**
 * Stop the run on an error in the log of Home Assistant from Spook or one
 * of the stand-ins: a page can look fine while a reader behind it failed.
 * Asked after the setup, and again after the shots.
 */
export async function checkTheLog(accessToken: string): Promise<void> {
  const connection = await connect(accessToken);
  const entries: {
    name: string;
    level: string;
    message: string[];
    source: [string, number];
  }[] = await connection.call("system_log/list");
  connection.close();

  const ours = entries.filter(
    (entry) =>
      ["ERROR", "CRITICAL"].includes(entry.level) &&
      (entry.name.startsWith("custom_components.") ||
        entry.source[0].includes("custom_components/")),
  );
  if (ours.length) {
    throw new Error(
      "Spook or a stand-in logged an error: " +
        ours
          .map((entry) => `${entry.name}: ${entry.message.join(" ")}`)
          .join("; "),
    );
  }
}

/**
 * Leave Spook's device for Home Assistant Cloud out of the pictures. This
 * home is not signed in to Home Assistant Cloud, so the switches of that
 * device are unavailable, and X-ray counts it as a device it cannot reach.
 * That is a false alarm of X-ray itself, to be fixed on its own; the device
 * is disabled here so it stays out of the pictures until then.
 */
async function leaveOutWhatIsNotThisHome(
  connection: Connection,
): Promise<void> {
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

export function readXrayState(): XrayState {
  return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
}
