/**
 * The routes of Zigbee2MQTT in X-ray: asked for only by a person, through
 * the confirm, never by the page itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayZigbee2MqttNetwork } from "@spook/shared/websocket/xray-zigbee2mqtt-routes";
import {
  enableAutoUnmount,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { momentWords } from "../src/xray-focus-words";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

// The English the page shows, so what a person reads is what is tested.
const strings = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../../custom_components/spook/translations/en.json",
    ),
    "utf8",
  ),
).config_panel;

const PREFIX = "component.spook.config_panel.";

/** Home Assistant's `localize` with Spook's English, placeholders filled in. */
const english = (key: string, values?: Record<string, unknown>): string => {
  if (!key.startsWith(PREFIX)) {
    return `<${key}>`;
  }
  const found = key
    .slice(PREFIX.length)
    .split(".")
    .reduce<unknown>(
      (at, part) =>
        at && typeof at === "object"
          ? (at as Record<string, unknown>)[part]
          : undefined,
      strings,
    );
  return typeof found === "string"
    ? found.replace(/\{(\w+)\}/g, (_, name: string) =>
        String(values?.[name] ?? `{${name}}`),
      )
    : "";
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});
enableAutoUnmount(afterEach);

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: null,
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  ...overrides,
});

const link = (
  from: string,
  to: string,
  overrides: Partial<XrayRealLink> = {},
): XrayRealLink => ({
  from,
  to,
  from_node: from,
  to_node: to,
  protocol: "zigbee",
  source: "zha",
  entry_id: "zha-entry",
  uses: true,
  known_from: "route_table",
  strength: "strong",
  value: 200,
  unit: "lqi",
  heard_by: "to",
  measured: { at: "2026-12-05T10:00:00Z", exact: true },
  to_home: false,
  sleeps: false,
  route_for: null,
  ...overrides,
});

/**
 * The kitchen of the Connections lens tests, as its recorded case has it:
 * the page reads it like the backend would.
 */
const zhaKitchen = () => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [],
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["coordinator", "plug", "sensor"],
      },
    ],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("plug", { name: "Kitchen plug" }),
      device("sensor", { name: "Sink sensor" }),
    ],
    counts: {
      floors: 0,
      areas: 1,
      devices: 3,
      things: 3,
      entities: 3,
      hubs: 1,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  fake.state.xrayLinks = {
    links: [
      link("plug", "coordinator", { to_home: true }),
      link("sensor", "plug", { strength: "weak", known_from: "child" }),
    ],
    signals: [],
    sources: [
      {
        protocol: "zigbee",
        integration: "zha",
        entry_id: "zha-entry",
        title: "Zigbee",
        problem: null,
        listen_only: [],
      },
    ],
  };
  return fake;
};

/** A kitchen on one Zigbee2MQTT, looked at by an administrator. */
const network = (
  overrides: Partial<XrayZigbee2MqttNetwork> = {},
): XrayZigbee2MqttNetwork => ({
  bridge: "bridge",
  entry_id: "mqtt-entry",
  topic: "zigbee2mqtt",
  devices: ["plug", "sensor"],
  asking_since: null,
  taken: null,
  unanswered: null,
  failure: null,
  ...overrides,
});

/** That kitchen, with one Zigbee2MQTT next to it, seen by an administrator. */
const kitchen = (admin = true) => {
  const fake = zhaKitchen();
  fake.hass.localize = vi.fn(english);
  fake.hass.user = { id: "frenck", name: "Frenck", is_admin: admin };
  fake.hass.devices = {
    bridge: {
      id: "bridge",
      name: "Zigbee2MQTT Bridge",
      name_by_user: null,
    },
  } as unknown as typeof fake.hass.devices;
  fake.state.zigbee2mqttRoutes = [network()];

  // A connection that can come back, like after a restart.
  const connection = new EventTarget();
  fake.hass.connection = Object.assign(fake.hass.connection, {
    addEventListener: connection.addEventListener.bind(connection),
    removeEventListener: connection.removeEventListener.bind(connection),
  });
  return {
    ...fake,
    reconnect: () => connection.dispatchEvent(new Event("ready")),
  };
};

const SIDE = "/xray?view=picture&lens=connections";
const words = strings.xray.zigbee2mqtt_routes;

const row = (wrapper: VueWrapper, bridge = "bridge") =>
  wrapper.find(`[data-xray-zigbee2mqtt-network="${bridge}"]`);
const button = (wrapper: VueWrapper, bridge = "bridge") =>
  row(wrapper, bridge).find("[data-xray-zigbee2mqtt-ask]");
/** What the live region of a row says, line by line. */
const status = (wrapper: VueWrapper, bridge = "bridge") =>
  row(wrapper, bridge)
    .find('[role="status"]')
    .findAll(":scope > span")
    .map((line) => line.text())
    .join(" ");
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

/** Presses the row's button, and waits for the confirm. */
const press = async (wrapper: VueWrapper, bridge = "bridge") => {
  (button(wrapper, bridge).element as HTMLElement).focus();
  await button(wrapper, bridge).trigger("click");
  await flushPromises();
};

/** Waits for what a dialog does in a later frame, like moving focus. */
const settle = async () => {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushPromises();
};

describe("routes from Zigbee2MQTT", () => {
  it("asks nothing by itself: not on a mount, a tick, a failure or a reconnect", async () => {
    const home = kitchen();
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(status(wrapper)).toBe(words.never);
    expect(button(wrapper).text()).toBe(words.ask);

    home.state.zigbee2mqttRoutes = [
      network({
        failure: {
          reason: "error",
          at: new Date().toISOString(),
          error: "Coordinator busy",
          minutes: null,
        },
      }),
    ];
    home.tickXray({ changed: ["zigbee2mqtt_routes"], areas: [] });
    home.tickXray({ changed: ["links", "devices"], areas: ["kitchen"] });
    await flushPromises();
    home.reconnect();
    await flushPromises();

    expect(status(wrapper)).toBe(
      "Zigbee2MQTT answered with an error: Coordinator busy",
    );
    expect(home.state.zigbee2mqttAsked).toEqual([]);
  });

  it("asks once per confirm, and says since when it runs", async () => {
    const home = kitchen();
    const { wrapper } = await mountPanel(home.hass, SIDE);

    await press(wrapper);
    expect(dialog()?.textContent).toContain(
      "Ask Zigbee2MQTT Bridge for its routes?",
    );
    expect(dialog()?.textContent).toContain(words.confirm.body);
    expect(home.state.zigbee2mqttAsked).toEqual([]);

    document.querySelector<HTMLElement>("[data-confirm]")!.click();
    await settle();

    expect(home.state.zigbee2mqttAsked).toEqual(["bridge"]);
    const since = home.state.zigbee2mqttRoutes[0]!.asking_since!;
    expect(status(wrapper)).toBe(
      `Asking since ${momentWords(since, home.hass, new Date())}`,
    );
    expect(button(wrapper).text()).toBe(words.asking);
    expect(button(wrapper).attributes("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button(wrapper).element);

    // While it runs, pressing again opens nothing and sends nothing.
    await press(wrapper);
    expect(dialog()).toBeNull();
    expect(home.state.zigbee2mqttAsked).toEqual(["bridge"]);
  });

  it("sends nothing on Not now, and gives focus back to the button", async () => {
    const home = kitchen();
    const { wrapper } = await mountPanel(home.hass, SIDE);

    await press(wrapper);
    await settle();
    const notNow = document.querySelector<HTMLElement>("[data-confirm-cancel]");
    // First focus on Not now: a second Enter never sends a request.
    expect(document.activeElement).toBe(notNow);

    notNow!.click();
    await settle();

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button(wrapper).element);
    expect(home.state.zigbee2mqttAsked).toEqual([]);
  });

  it("sends nothing on Escape", async () => {
    const home = kitchen();
    const { wrapper } = await mountPanel(home.hass, SIDE);

    await press(wrapper);
    await settle();
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button(wrapper).element);
    expect(home.state.zigbee2mqttAsked).toEqual([]);
  });

  it("shows the request of another tab as running, without an error", async () => {
    const home = kitchen();
    const { wrapper } = await mountPanel(home.hass, SIDE);

    // Another tab asked a minute ago; this one has not heard yet.
    const first = new Date(Date.now() - 60_000).toISOString();
    home.state.zigbee2mqttRoutes[0]!.asking_since = first;
    await press(wrapper);
    document.querySelector<HTMLElement>("[data-confirm]")!.click();
    await settle();

    expect(status(wrapper)).toBe(
      `Asking since ${momentWords(first, home.hass, new Date())}`,
    );
    expect(row(wrapper).find(".text-warning").exists()).toBe(false);
  });

  it("reads a request that runs when it comes back", async () => {
    const home = kitchen();
    const since = new Date(Date.now() - 120_000).toISOString();
    home.state.zigbee2mqttRoutes = [network({ asking_since: since })];
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(status(wrapper)).toBe(
      `Asking since ${momentWords(since, home.hass, new Date())}`,
    );
    expect(button(wrapper).text()).toBe(words.asking);
    expect(home.state.zigbee2mqttAsked).toEqual([]);
  });

  it("says the moment of the routes, and the routers that did not answer", async () => {
    const home = kitchen();
    const taken = new Date().toISOString();
    home.state.zigbee2mqttRoutes = [network({ taken, unanswered: 2 })];
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(status(wrapper)).toBe(
      `Routes from ${momentWords(taken, home.hass, new Date())}` +
        " Routers that did not answer: 2",
    );
    expect(button(wrapper).text()).toBe(words.ask_again);
  });

  it.each([
    ["not_connected", words.refused.not_connected],
    ["offline", words.refused.offline],
    ["no_topic", words.refused.no_topic],
    ["something_else", words.refused.unsent],
  ])("says why it sent nothing: %s", async (code, said) => {
    const home = kitchen();
    home.state.refuseZigbee2MqttAsk = { code, message: "No." };
    const { wrapper } = await mountPanel(home.hass, SIDE);

    await press(wrapper);
    document.querySelector<HTMLElement>("[data-confirm]")!.click();
    await settle();

    expect(status(wrapper)).toBe(`${words.never} ${said}`);
    expect(button(wrapper).text()).toBe(words.ask);
    expect(home.state.zigbee2mqttAsked).toEqual(["bridge"]);
  });

  it.each([
    [
      "timeout",
      { minutes: 7, error: null },
      "Zigbee2MQTT gave no answer within 7 minutes. It may still be busy, so wait a while before you ask again.",
    ],
    ["unreadable", { minutes: null, error: null }, words.failure.unreadable],
  ] as const)("says a failure: %s", async (reason, fields, said) => {
    const home = kitchen();
    home.state.zigbee2mqttRoutes = [
      network({
        failure: { reason, at: new Date().toISOString(), ...fields },
      }),
    ];
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(status(wrapper)).toBe(said);
  });

  it("names the topic of each network when there are two", async () => {
    const home = kitchen();
    home.state.zigbee2mqttRoutes = [
      network(),
      network({ bridge: "upstairs", topic: "z2m_upstairs", devices: [] }),
    ];
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(row(wrapper).text()).toContain("on zigbee2mqtt");
    expect(row(wrapper, "upstairs").text()).toContain("on z2m_upstairs");
  });

  it("shows the routes, without the button, to someone who is no administrator", async () => {
    const home = kitchen(false);
    const taken = new Date().toISOString();
    home.state.zigbee2mqttRoutes = [network({ taken })];
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(status(wrapper)).toContain("Routes from");
    expect(button(wrapper).exists()).toBe(false);
  });

  it("reads the links again when the routes changed", async () => {
    const home = kitchen();
    await mountPanel(home.hass, SIDE);
    const before = home.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/connections",
    ).length;

    home.tickXray({ changed: ["zigbee2mqtt_routes"], areas: [] });
    await flushPromises();

    const after = home.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/connections",
    ).length;
    expect(after).toBe(before + 1);
  });

  it("comes after the weak ways in on the list, not before them in the side", async () => {
    const home = kitchen();
    const { wrapper } = await mountPanel(
      home.hass,
      "/xray?view=list&lens=connections",
    );

    const blocks = wrapper.findAll("[data-xray-zigbee2mqtt-routes]");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].element.closest("[data-xray-weak]")).not.toBeNull();
    const fetches = home.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/zigbee2mqtt_routes",
    );
    expect(fetches).toHaveLength(1);
  });

  it("says a read that failed where it showed rows, and Try again reads the list only", async () => {
    const home = kitchen();
    home.state.zigbee2mqttRoutes = [network()];
    const { wrapper } = await mountPanel(home.hass, SIDE);
    expect(row(wrapper).exists()).toBe(true);

    home.state.failZigbee2MqttRoutes = {
      code: "unknown_error",
      message: "Broken.",
    };
    home.tickXray({ changed: ["zigbee2mqtt_routes"], areas: [] });
    await flushPromises();

    const failed = wrapper.find("[data-xray-zigbee2mqtt-failed]");
    expect(failed.text()).toContain(words.failed);
    expect(row(wrapper).exists()).toBe(false);

    home.state.failZigbee2MqttRoutes = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(row(wrapper).exists()).toBe(true);
    expect(wrapper.find("[data-xray-zigbee2mqtt-failed]").exists()).toBe(false);
    expect(home.state.zigbee2mqttAsked).toEqual([]);
  });

  it("says nothing of a failed read where it showed no rows", async () => {
    const home = kitchen();
    home.state.failZigbee2MqttRoutes = {
      code: "unknown_error",
      message: "Broken.",
    };
    const { wrapper } = await mountPanel(home.hass, SIDE);

    expect(wrapper.find("[data-xray-zigbee2mqtt-routes]").exists()).toBe(false);
  });

  it("says a failed read on the list too, and reads again from there", async () => {
    const home = kitchen();
    home.state.zigbee2mqttRoutes = [network()];
    const { wrapper } = await mountPanel(
      home.hass,
      "/xray?view=list&lens=connections",
    );
    expect(row(wrapper).exists()).toBe(true);

    home.state.failZigbee2MqttRoutes = {
      code: "unknown_error",
      message: "Broken.",
    };
    home.tickXray({ changed: ["zigbee2mqtt_routes"], areas: [] });
    await flushPromises();

    const failed = wrapper.find("[data-xray-zigbee2mqtt-failed]");
    expect(failed.exists()).toBe(true);

    home.state.failZigbee2MqttRoutes = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(row(wrapper).exists()).toBe(true);
    expect(home.state.zigbee2mqttAsked).toEqual([]);
  });
});
