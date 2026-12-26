/** X-ray's No room yet: the list, the way back to it, and the nudge. */
import type {
  XrayArea,
  XrayAreaDevice,
} from "@spook/shared/websocket/xray-area";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { icons } from "@iconify-json/mdi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readHome } from "../src/xray";
import {
  changesNoRoom,
  groupByIntegration,
  mostHaveNoRoom,
  rowsOf,
  sentenceOf,
  standIn,
  type NoRoomRow,
} from "../src/xray-no-room";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  sessionStorage.clear();
  vi.restoreAllMocks();
});
enableAutoUnmount(afterEach);

const device = (
  id: string,
  overrides: Partial<XrayAreaDevice> = {},
): XrayAreaDevice => ({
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
  integration_name: "Zigbee Home Automation",
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  manufacturer: null,
  model: null,
  entities: [],
  ...overrides,
});

const noRoom = (overrides: Partial<XrayArea> = {}): XrayArea => ({
  area: null,
  devices: [],
  entities: [],
  links: [],
  others: {},
  ...overrides,
});

const row = (overrides: Partial<NoRoomRow> = {}): NoRoomRow => ({
  id: "row",
  name: "Row",
  domain: null,
  device_class: null,
  icon: null,
  kind: "device",
  integration: null,
  manufacturer: null,
  model: null,
  off: false,
  mark: "device",
  battery: null,
  through: null,
  partOf: null,
  ...overrides,
});

// What the test strings look like: the key, and what went into it.
const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

describe("grouping by integration", () => {
  const item = (name: string, integration: string | null) => ({
    name,
    integration,
  });

  it("puts the biggest group first, and a tie by name", () => {
    const groups = groupByIntegration(
      [
        item("a", "Shelly"),
        item("b", "Shelly"),
        item("c", "ESPHome"),
        item("d", "ESPHome"),
        item("e", "Philips Hue"),
        item("f", "Philips Hue"),
        item("g", "Philips Hue"),
      ],
      5,
      "en",
    );

    expect(groups.map((group) => group.name)).toEqual([
      "Philips Hue",
      "ESPHome",
      "Shelly",
    ]);
  });

  it("folds groups of one into everything else, last, by name", () => {
    const groups = groupByIntegration(
      [
        item("Motion", "Zigbee Home Automation"),
        item("Door", "Zigbee Home Automation"),
        item("Printer", "Bambu Lab"),
        item("Mower", "Husqvarna"),
      ],
      5,
      "en",
    );

    expect(groups).toEqual([
      {
        name: "Zigbee Home Automation",
        items: [
          item("Door", "Zigbee Home Automation"),
          item("Motion", "Zigbee Home Automation"),
        ],
      },
      {
        name: null,
        items: [item("Mower", "Husqvarna"), item("Printer", "Bambu Lab")],
      },
    ]);
  });

  it("names only as many groups as asked, and folds the rest", () => {
    const items = ["A", "B", "C", "D"].flatMap((name) => [
      item(`${name}1`, name),
      item(`${name}2`, name),
    ]);

    const groups = groupByIntegration(items, 2, "en");

    expect(groups.map((group) => group.name)).toEqual(["A", "B", null]);
    expect(groups[2]!.items.map((each) => each.name)).toEqual([
      "C1",
      "C2",
      "D1",
      "D2",
    ]);
  });

  it("keeps the name of a group that would be alone in everything else", () => {
    const groups = groupByIntegration(
      [item("a", "Shelly"), item("b", "Shelly"), item("c", "Mobile app")],
      5,
      "en",
    );

    expect(groups.map((group) => group.name)).toEqual(["Shelly", "Mobile app"]);
  });

  it("never names devices without an integration, however many", () => {
    const groups = groupByIntegration(
      [
        item("a", "Shelly"),
        item("b", "Shelly"),
        item("c", null),
        item("d", null),
        item("e", "Bambu Lab"),
        item("f", "Husqvarna"),
      ],
      5,
      "en",
    );

    // One group for all of them together, not one more without a name.
    expect(groups.map((group) => group.name)).toEqual(["Shelly", null]);
    expect(groups[1]!.items.map((each) => each.name)).toEqual([
      "c",
      "d",
      "e",
      "f",
    ]);
  });
});

describe("the rows", () => {
  it("has one row per physical thing: the other half of a twin is left out", () => {
    // The backend gives a twin without a room of its own the room of its
    // leader. Two twins without one are both in no room, and the leader
    // stands for the thing, like it does in the picture.
    const rows = rowsOf(
      noRoom({
        devices: [
          device("plug", { same_as: ["client"] }),
          device("client", { same_as: ["plug"], twin_of: "plug" }),
        ],
      }),
    );

    expect(rows.map((each) => each.id)).toEqual(["plug"]);
  });

  it("names the hub a device connects through, and where that is", () => {
    const rows = rowsOf(
      noRoom({
        devices: [
          device("motion", { hub: "coordinator" }),
          device("button", { hub: "stick" }),
          device("stick", { kind: "hub", name: "Old stick" }),
        ],
        others: { coordinator: { name: "Coordinator", area: "utility" } },
      }),
    );

    expect(rows.find((each) => each.id === "motion")?.through).toEqual({
      name: "Coordinator",
      area: "utility",
    });
    // On this list itself: no room either.
    expect(rows.find((each) => each.id === "button")?.through).toEqual({
      name: "Old stick",
      area: null,
    });
    expect(rows.find((each) => each.id === "stick")?.kind).toBe("hub");
  });

  it("says when a device is switched off", () => {
    const [off] = rowsOf(
      noRoom({ devices: [device("phone", { state: "disabled" })] }),
    );
    expect(off?.off).toBe(true);
  });

  it("is switched off only when every half of a twin is, like in the picture", () => {
    // The leader is disabled, its twin still works: the thing is on.
    const [working] = rowsOf(
      noRoom({
        devices: [
          device("plug", { state: "disabled", same_as: ["client"] }),
          device("client", { same_as: ["plug"], twin_of: "plug" }),
        ],
      }),
    );
    expect(working?.off).toBe(false);

    const [off] = rowsOf(
      noRoom({
        devices: [
          device("plug", { state: "disabled", same_as: ["client"] }),
          device("client", {
            state: "disabled",
            same_as: ["plug"],
            twin_of: "plug",
          }),
        ],
      }),
    );
    expect(off?.off).toBe(true);
  });

  it("marks a low battery, not reachable and switched off, like in the picture", () => {
    const rows = rowsOf(
      noRoom({
        devices: [
          device("door", { battery: 8, battery_low: true }),
          device("motion", { battery: 60 }),
          device("plug", { state: "unavailable" }),
          device("phone", { state: "disabled" }),
        ],
      }),
    );
    const marks = Object.fromEntries(
      rows.map((each) => [each.id, [each.mark, each.battery]]),
    );

    expect(marks).toEqual({
      door: ["low", 8],
      motion: ["device", 60],
      plug: ["unreachable", null],
      phone: ["off", null],
    });
  });

  it("says not reachable over a low battery, like in the picture", () => {
    const [both] = rowsOf(
      noRoom({
        devices: [
          device("door", {
            state: "unavailable",
            battery: 8,
            battery_low: true,
          }),
        ],
      }),
    );
    expect(both?.mark).toBe("unreachable");
  });

  it("has the emptiest battery of a twin, low when any half is", () => {
    const [door] = rowsOf(
      noRoom({
        devices: [
          device("door", { battery: 60, same_as: ["client"] }),
          device("client", {
            battery: 8,
            battery_low: true,
            same_as: ["door"],
            twin_of: "door",
          }),
        ],
      }),
    );
    expect([door?.mark, door?.battery]).toEqual(["low", 8]);
  });

  it("is a hub when any half of a twin is one, like in the picture", () => {
    const [bridge] = rowsOf(
      noRoom({
        devices: [
          device("bridge", { same_as: ["client"] }),
          device("client", {
            kind: "hub",
            same_as: ["bridge"],
            twin_of: "bridge",
          }),
        ],
      }),
    );
    expect(bridge?.kind).toBe("hub");
  });
});

describe("what a row says", () => {
  const areaName = (id: string) => `Area ${id}`;

  it("says who made it, and what it connects through, where", () => {
    expect(
      sentenceOf(
        row({
          manufacturer: "Aqara",
          model: "lumi.sensor_motion.aq2",
          through: { name: "Coordinator", area: "utility" },
        }),
        t,
        areaName,
      ),
    ).toBe(
      'xray.no_room.made {"manufacturer":"Aqara","model":"lumi.sensor_motion.aq2"} ' +
        'xray.no_room.through {"hub":"Coordinator","area":"Area utility"}',
    );
  });

  it("makes do with a maker or a model alone", () => {
    expect(sentenceOf(row({ model: "ESP32" }), t, areaName)).toBe(
      'xray.no_room.made_one {"made":"ESP32"}',
    );
  });

  it("ends a sentence once, also after a maker that ends in a period", () => {
    // Like "Nabu Casa Inc.", which the device registry has as is.
    expect(
      sentenceOf(row({ manufacturer: "Nabu Casa Inc." }), t, areaName),
    ).toBe('xray.no_room.made_one {"made":"Nabu Casa Inc"}');
    expect(
      sentenceOf(row({ manufacturer: "Acme Inc.", model: "X1." }), t, areaName),
    ).toBe('xray.no_room.made {"manufacturer":"Acme Inc.","model":"X1"}');
  });

  it("says when the hub has no room either", () => {
    expect(
      sentenceOf(
        row({ through: { name: "Old stick", area: null } }),
        t,
        areaName,
      ),
    ).toBe('xray.no_room.through_no_room {"hub":"Old stick"}');
  });

  it("names the device a part belongs to", () => {
    expect(
      sentenceOf(
        row({ partOf: { name: "Power strip", area: null } }),
        t,
        areaName,
      ),
    ).toBe('xray.no_room.part_of_no_room {"device":"Power strip"}');
    expect(
      sentenceOf(
        row({ partOf: { name: "Power strip", area: "office" } }),
        t,
        areaName,
      ),
    ).toBe(
      'xray.no_room.part_of {"device":"Power strip","area":"Area office"}',
    );
  });

  it("says first what needs a look, the way the list does", () => {
    expect(
      sentenceOf(
        row({ mark: "low", battery: 8, manufacturer: "Aqara" }),
        t,
        areaName,
      ),
    ).toBe(
      'xray.list.device.low {"level":8} xray.no_room.made_one {"made":"Aqara"}',
    );
    expect(sentenceOf(row({ mark: "low" }), t, areaName)).toBe(
      "xray.list.device.low_no_level",
    );
    expect(sentenceOf(row({ mark: "unreachable" }), t, areaName)).toBe(
      "xray.list.device.unreachable",
    );
    // Switched off has its badge, and nothing more to say.
    expect(sentenceOf(row({ mark: "off", off: true }), t, areaName)).toBe("");
  });

  it("says nothing when there is nothing to say", () => {
    expect(sentenceOf(row(), t, areaName)).toBe("");
  });
});

describe("which ticks change the list", () => {
  const tick = (
    areas: (string | null)[],
    changed: string[] = ["states"],
  ): XrayTick => ({ changed, areas });
  const answer = noRoom({
    others: { coordinator: { name: "Coordinator", area: "utility" } },
  });

  it("asks again when a tick names no room", () => {
    expect(changesNoRoom(tick(["kitchen", null]), answer)).toBe(true);
    expect(changesNoRoom(tick([null]), undefined)).toBe(true);
  });

  it("asks again for an area a row names, like a hub that moved", () => {
    expect(changesNoRoom(tick(["utility"]), answer)).toBe(true);
  });

  it("leaves the list be for any other area", () => {
    expect(changesNoRoom(tick(["kitchen"]), answer)).toBe(false);
    expect(changesNoRoom(tick([]), answer)).toBe(false);
    expect(changesNoRoom(tick(["kitchen"], ["entities"]), answer)).toBe(false);
  });

  it("asks again for any change to a device, wherever it is", () => {
    // A device in the kitchen that starts to connect through a bridge in
    // no room makes that bridge a hub. The tick names only the kitchen.
    expect(changesNoRoom(tick(["kitchen"], ["devices"]), answer)).toBe(true);
    expect(changesNoRoom(tick([], ["devices", "states"]), answer)).toBe(true);
  });
});

describe("standing in for a row that went", () => {
  it("stays on a row that is still there", () => {
    expect(standIn(["a", "b", "c"], ["a", "b", "c"], "b")).toBe("b");
  });

  it("goes to the next one still there, else the one before", () => {
    expect(standIn(["a", "b", "c", "d"], ["a", "d"], "b")).toBe("d");
    expect(standIn(["a", "b", "c"], ["a"], "c")).toBe("a");
  });

  it("goes to the first row when none of the old ones is left", () => {
    // Every row it knew got a room, and new ones came in at the same time.
    expect(standIn(["a", "b"], ["c", "d"], "a")).toBe("c");
    // A place kept from a list that looked different altogether.
    expect(standIn([], ["c", "d"], "a")).toBe("c");
  });

  it("has nowhere to go in an empty list", () => {
    expect(standIn(["a"], [], "a")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The page.
// ---------------------------------------------------------------------------

/** Home Assistant, with an answer to `spook/xray/area` for no room. */
const withNoRoom = (answer: XrayArea) => {
  const assistant = homeAssistant();
  const state = {
    noRoom: answer,
    /** Set to make `spook/xray/area` fail with this error. */
    refuse: undefined as { code: string; message: string } | undefined,
  };
  const faked = assistant.callWS.getMockImplementation()!;
  assistant.callWS.mockImplementation((async (
    message: Record<string, unknown>,
  ) => {
    if (message.type === "spook/xray/area") {
      expect(message.area_id).toBeNull();
      if (state.refuse) {
        throw state.refuse;
      }
      return structuredClone(state.noRoom);
    }
    return faked(message);
  }) as typeof faked);

  /** Sends a tick of `spook/xray/subscribe`, like the backend does. */
  const tick = (areas: (string | null)[], changed = ["devices"]) => {
    const subscribe = vi.mocked(assistant.hass.connection.subscribeMessage);
    const [callback] = [...subscribe.mock.calls]
      .reverse()
      .find(
        ([, message]) =>
          (message as { type: string }).type === "spook/xray/subscribe",
      )!;
    callback({ changed, areas });
  };

  const asks = () =>
    assistant.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/area",
    ).length;

  return { ...assistant, state, tick, asks };
};

const twelve = () =>
  noRoom({
    devices: [
      device("motion", {
        name: "Motion sensor",
        manufacturer: "Aqara",
        model: "lumi.sensor_motion.aq2",
        hub: "coordinator",
        domain: "binary_sensor",
      }),
      device("door", { name: "Door sensor", hub: "coordinator" }),
      device("lamp", {
        name: "Hue lamp",
        integration_name: "Philips Hue",
        domain: "light",
      }),
      device("phone", {
        name: "Old phone",
        integration_name: "Mobile app",
        state: "disabled",
      }),
    ],
    others: { coordinator: { name: "Coordinator", area: "utility" } },
  });

const rowIds = (wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"]) =>
  wrapper
    .findAll("[data-no-room-row]")
    .map((each) => each.attributes("data-no-room-row"));

describe("the list of No room yet", () => {
  it("tries again on request after a read that failed", async () => {
    const { hass, state, asks } = withNoRoom(twelve());
    state.refuse = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.failed",
    );

    state.refuse = undefined;
    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(asks()).toBe(2);
    expect(rowIds(wrapper)).toEqual(["door", "motion", "lamp", "phone"]);
  });

  it("keeps the lens on the way home of a device", async () => {
    const { hass } = withNoRoom(twelve());
    const { wrapper } = await mountPanel(
      hass,
      "/xray/no-room?lens=connections",
    );

    expect(
      wrapper.find('[data-no-room-focus="motion"]').attributes("href"),
    ).toBe("/xray/device/motion?lens=connections");
  });

  it("lists every device by integration, each a door into Home Assistant", async () => {
    const { hass } = withNoRoom(twelve());
    hass.areas = { utility: { area_id: "utility", name: "Utility room" } };
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    expect(wrapper.find("h1").attributes("aria-label")).toContain(
      'xray.corner.label {"count":4}',
    );
    // Zigbee has two; the two of one each fold into everything else.
    expect(rowIds(wrapper)).toEqual(["door", "motion", "lamp", "phone"]);

    const motion = wrapper.find('[data-no-room-row="motion"]');
    expect(motion.element.tagName).toBe("A");
    expect(motion.attributes("href")).toBe("/config/devices/device/motion");
    expect(motion.attributes("aria-label")).toContain(
      'xray.no_room.give_label {"device":"Motion sensor"}',
    );
    // Its way home is a separate link next to it.
    const walk = wrapper.find('[data-no-room-focus="motion"]');
    expect(walk.attributes("href")).toBe("/xray/device/motion");
    expect(walk.attributes("aria-label")).toContain(
      'xray.no_room.way_home {"device":"Motion sensor"}',
    );
    // The sentence under it describes it, with the room by its name now.
    const described = wrapper.find(`#${motion.attributes("aria-describedby")}`);
    expect(described.text()).toContain(
      'xray.no_room.through {"hub":"Coordinator","area":"Utility room"}',
    );

    expect(
      wrapper.find('[data-no-room-row="phone"]').attributes("data-off"),
    ).toBeDefined();
    expect(wrapper.find('[data-xray-known="off"]').text()).toContain(
      'xray.no_room.off_one {"device":"Old phone"}',
    );
  });

  it("marks a row that needs a look, the way the list does", async () => {
    const answer = twelve();
    answer.devices[1] = device("door", {
      name: "Door sensor",
      hub: "coordinator",
      battery: 8,
      battery_low: true,
    });
    answer.devices.push(
      device("plug", { name: "Plug", state: "unavailable", battery: 5 }),
    );
    const { hass } = withNoRoom(answer);
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    const door = wrapper.find('[data-no-room-row="door"]');
    expect(door.attributes("data-mark")).toBe("low");
    expect(door.find('[data-badge="low"]').text()).toContain(
      'xray.list.badge.level {"level":8}',
    );
    const described = wrapper.find(`#${door.attributes("aria-describedby")}`);
    expect(described.text()).toContain('xray.list.device.low {"level":8}');

    const plug = wrapper.find('[data-no-room-row="plug"]');
    expect(plug.attributes("data-mark")).toBe("unreachable");
    expect(plug.find('[data-badge="unreachable"]').exists()).toBe(true);
    expect(plug.find('[data-badge="low"]').exists()).toBe(false);

    const phone = wrapper.find('[data-no-room-row="phone"]');
    expect(phone.attributes("data-mark")).toBe("off");
    expect(phone.find('[data-badge="off"]').text()).toContain(
      "xray.no_room.off",
    );
    expect(
      wrapper.find('[data-no-room-row="motion"]').find("[data-badge]").exists(),
    ).toBe(false);
  });

  it("drops a device that got a room by itself, asking only when no room changed", async () => {
    const { hass, state, tick, asks } = withNoRoom(twelve());
    const { wrapper } = await mountPanel(hass, "/xray/no-room");
    expect(asks()).toBe(1);

    // Somewhere else in the home: the list stays as it is.
    tick(["kitchen"], ["states"]);
    await flushPromises();
    expect(asks()).toBe(1);

    state.noRoom.devices = state.noRoom.devices.filter(
      (each) => each.id !== "lamp",
    );
    tick(["living_room", null]);
    await flushPromises();

    expect(asks()).toBe(2);
    expect(rowIds(wrapper)).toEqual(["door", "motion", "phone"]);
  });

  it("hands the focus to the next row when the focused one leaves", async () => {
    const { hass, state, tick } = withNoRoom(twelve());
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    (wrapper.find('[data-no-room-row="door"]').element as HTMLElement).focus();
    state.noRoom.devices = state.noRoom.devices.filter(
      (each) => each.id !== "door",
    );
    tick([null]);
    await flushPromises();

    expect(document.activeElement?.getAttribute("data-no-room-row")).toBe(
      "motion",
    );
  });

  it("keeps the focus on a row that moves into another group", async () => {
    const answer = twelve();
    answer.devices.push(
      device("lamp2", { name: "Hue lamp 2", integration_name: "Philips Hue" }),
    );
    const { hass, state, tick } = withNoRoom(answer);
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    // Philips Hue has two, so it is a group of its own.
    const lamp = wrapper.find('[data-no-room-row="lamp"]');
    (lamp.element as HTMLElement).focus();
    state.noRoom.devices = state.noRoom.devices.filter(
      (each) => each.id !== "lamp2",
    );
    tick([null]);
    await flushPromises();

    // Alone now, it is in everything else: a new element, the same row.
    expect(wrapper.find('[data-no-room-row="lamp"]').element).not.toBe(
      lamp.element,
    );
    expect(document.activeElement?.getAttribute("data-no-room-row")).toBe(
      "lamp",
    );
  });

  it("lands where it was after a trip to Home Assistant", async () => {
    const navigate = vi.fn();
    vi.spyOn(window, "parent", "get").mockReturnValue({
      customPanel: { navigate },
    } as unknown as Window);
    const { hass, state } = withNoRoom(twelve());
    const first = await mountPanel(hass, "/xray/no-room");
    const list = first.wrapper.find("[data-xray-no-room]")
      .element as HTMLElement;
    list.scrollTop = 120;

    await first.wrapper.find('[data-no-room-row="motion"]').trigger("click");
    expect(navigate).toHaveBeenCalledWith("/config/devices/device/motion");
    first.wrapper.unmount();

    // Home Assistant takes the panel down, and makes it again on the way
    // back. The device got a room in the meantime.
    state.noRoom.devices = state.noRoom.devices.filter(
      (each) => each.id !== "motion",
    );
    const { wrapper } = await mountPanel(hass, "/xray/no-room");
    await flushPromises();

    expect(
      (wrapper.find("[data-xray-no-room]").element as HTMLElement).scrollTop,
    ).toBe(120);
    expect(document.activeElement?.getAttribute("data-no-room-row")).toBe(
      "lamp",
    );
  });

  it("celebrates once every device has a room, with the way back", async () => {
    const { hass } = withNoRoom(noRoom());
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    const done = wrapper.find("[data-xray-no-room-done]");
    expect(done.text()).toContain("xray.no_room.done_title");
    expect(done.find("a").attributes("href")).toContain("/xray");
    expect(wrapper.find("[data-no-room-row]").exists()).toBe(false);
  });

  it("hands the focus to the celebration when the last focused row leaves", async () => {
    const { hass, state, tick } = withNoRoom(twelve());
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    (wrapper.find('[data-no-room-row="door"]').element as HTMLElement).focus();
    state.noRoom.devices = [];
    tick([null]);
    await flushPromises();

    // Not lost to the page: on what says the list is done, which a screen
    // reader reads, with the way back right after it.
    expect(document.activeElement?.hasAttribute("data-no-room-done")).toBe(
      true,
    );
    expect(document.activeElement?.textContent).toContain(
      "xray.no_room.done_title",
    );
  });

  it("lands on the celebration after giving the last device a room", async () => {
    const navigate = vi.fn();
    vi.spyOn(window, "parent", "get").mockReturnValue({
      customPanel: { navigate },
    } as unknown as Window);
    const { hass, state } = withNoRoom(
      noRoom({ devices: [device("phone", { name: "Old phone" })] }),
    );
    const first = await mountPanel(hass, "/xray/no-room");
    await first.wrapper.find('[data-no-room-row="phone"]').trigger("click");
    first.wrapper.unmount();

    state.noRoom.devices = [];
    await mountPanel(hass, "/xray/no-room");
    await flushPromises();

    expect(document.activeElement?.hasAttribute("data-no-room-done")).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// The nudge on the whole home.
// ---------------------------------------------------------------------------

const overviewDevice = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => {
  const { manufacturer, model, entities, ...row } = device(id, overrides);
  void manufacturer;
  void model;
  void entities;
  return row;
};

/** A home with a kitchen, `placed` devices in it, and `away` without a room. */
const homeOf = (
  placed: number,
  away: XrayDevice[],
  extra: XrayDevice[] = [],
): XrayOverview => {
  const inKitchen = Array.from({ length: placed }, (_, index) =>
    overviewDevice(`placed${index}`),
  );
  return xrayOverview({
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: inKitchen.map((each) => each.id),
      },
    ],
    devices: [...inKitchen, ...away, ...extra],
    no_room: [...away, ...extra]
      .filter((each) => each.kind !== "service")
      .map((each) => each.id),
    counts: { ...xrayOverview().counts, areas: 1 },
  });
};

const away = (count: number, integration = "Shelly") =>
  Array.from({ length: count }, (_, index) =>
    overviewDevice(`${integration}${index}`, { integration_name: integration }),
  );

describe("the nudge when most of the home has no room", () => {
  it("shows once more devices have no room than have one", () => {
    expect(mostHaveNoRoom(readHome(homeOf(3, away(4))))).toBe(true);
    expect(mostHaveNoRoom(readHome(homeOf(3, away(3))))).toBe(false);
    expect(mostHaveNoRoom(readHome(homeOf(3, away(2))))).toBe(false);
  });

  it("counts a twin once and a service not at all, like the picture", () => {
    // Four devices without a room, but they are three things, one of them
    // a service: two physical things against three in the kitchen.
    const overview = homeOf(3, away(2), [
      overviewDevice("client", { twin_of: "Shelly0", same_as: ["Shelly0"] }),
      overviewDevice("weather", { kind: "service" }),
    ]);
    expect(overview.no_room).toHaveLength(3);
    expect(mostHaveNoRoom(readHome(overview))).toBe(false);
  });

  it("carries the page, with the way to the list and the count by integration", async () => {
    const { hass, state } = homeAssistant();
    state.xray = homeOf(2, [...away(5), ...away(2, "Philips Hue")]);
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    const hero = wrapper.find("[data-xray-hero]");
    expect(hero.text()).toContain("xray.hero.title");
    expect(hero.text()).toContain('xray.hero.text {"count":7,"total":9}');
    expect(hero.find("[data-xray-hero-show]").attributes("href")).toContain(
      "/xray/no-room",
    );
    expect(
      hero
        .findAll("[data-xray-hero-group]")
        .map((group) => group.attributes("aria-label")),
    ).toEqual([
      '<component.spook.config_panel.xray.no_room.group_label {"integration":"Shelly","count":5}>',
      '<component.spook.config_panel.xray.no_room.group_label {"integration":"Philips Hue","count":2}>',
    ]);
    // The house is still there, below it, with the switch to the list.
    expect(hero.find("[data-xray-area]").exists()).toBe(true);
    expect(hero.find('[data-xray-view="list"]').exists()).toBe(true);
  });

  it("gives the house the whole width, the groups above it", async () => {
    // Beside the groups, the house had what was left of the width, and
    // fitted at half its size or less.
    const { hass, state } = homeAssistant();
    state.xray = homeOf(2, [...away(5), ...away(2, "Philips Hue")]);
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    const groups = wrapper.find("[data-xray-hero-groups]");
    const house = wrapper.find("[data-xray-hero-picture]");
    expect(house.exists()).toBe(true);
    expect(groups.element.parentElement).toBe(house.element.parentElement);
    expect(groups.element.parentElement!.className).not.toMatch(/flex-row/);
    expect(
      groups.element.compareDocumentPosition(house.element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Tall enough to read, with the page scrolling for what is above it.
    expect(house.classes().join(" ")).toMatch(/lg:min-h-/);
  });

  it("leads the list too, above it, without the squares", async () => {
    const { hass, state } = homeAssistant();
    state.xray = homeOf(2, [...away(5), ...away(2, "Philips Hue")]);
    const { wrapper } = await mountPanel(hass, "/xray?view=list");

    const hero = wrapper.find("[data-xray-hero]");
    expect(hero.text()).toContain('xray.hero.text {"count":7,"total":9}');
    expect(hero.find("[data-xray-hero-show]").attributes("href")).toContain(
      "/xray/no-room",
    );
    // The list is words: the squares by integration stay with the picture.
    expect(hero.find("[data-xray-hero-groups]").exists()).toBe(false);

    // The nudge first, then the list, with its switch to the picture.
    const html = hero.html();
    expect(hero.find("[data-xray-list]").exists()).toBe(true);
    expect(html.indexOf("data-xray-hero-show")).toBeLessThan(
      html.indexOf("data-xray-list"),
    );
    expect(hero.find('[data-xray-view="picture"]').exists()).toBe(true);
  });

  it("offers the list in a home without areas, where nothing has a room", async () => {
    const { hass, state } = homeAssistant();
    state.xray = xrayOverview({
      devices: away(3),
      no_room: away(3).map((each) => each.id),
    });
    const { wrapper } = await mountPanel(hass, "/xray");

    // No house to draw, so no nudge beside one: the empty state, with the
    // way to the devices as well as to the areas.
    const empty = wrapper.find("[data-xray-empty]");
    expect(wrapper.find("[data-xray-hero]").exists()).toBe(false);
    expect(
      empty.find("[data-xray-empty-no-room]").attributes("href"),
    ).toContain("/xray/no-room");
  });

  it("leaves the list out of an empty home without devices", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-empty-no-room]").exists()).toBe(false);
  });

  it("changes nothing on the page below that", async () => {
    const { hass, state } = homeAssistant();
    state.xray = homeOf(3, away(3));

    const picture = (await mountPanel(hass, "/xray?view=picture")).wrapper;
    expect(picture.find("[data-xray-hero]").exists()).toBe(false);
    expect(picture.find("[data-xray-area]").exists()).toBe(true);

    const list = (await mountPanel(hass, "/xray?view=list")).wrapper;
    expect(list.find("[data-xray-hero]").exists()).toBe(false);
    expect(list.find("[data-xray-list]").exists()).toBe(true);
  });
});

describe("touch on a phone", () => {
  // The canvas takes touch for itself, to pan and zoom the house. Where the
  // page scrolls under it, like on a phone, a swipe that starts there has
  // to scroll the page again.
  const xrayCss = readFileSync(
    join(import.meta.dirname, "../src/assets/xray.css"),
    "utf8",
  );
  const backdrop =
    /\.xray-canvas\.xray-backdrop\s*\{[^}]*touch-action:\s*([a-z-]+)/;

  it("hands touch back to the page on a canvas that is only a backdrop", () => {
    expect(xrayCss).toMatch(/\.xray-canvas\s*\{[^}]*touch-action:\s*none/);
    expect(xrayCss.match(backdrop)?.[1]).not.toBe("none");
    expect(xrayCss.match(backdrop)?.[1]).toBeDefined();
  });

  it("scrolls the list of No room yet with a swipe", async () => {
    const { hass } = withNoRoom(twelve());
    const { wrapper } = await mountPanel(hass, "/xray/no-room");

    expect(wrapper.find("[data-xray-no-room]").classes()).toContain(
      "xray-backdrop",
    );
  });

  it("scrolls past the nudge with a swipe, and leaves the house its gestures", async () => {
    const { hass, state } = homeAssistant();
    state.xray = homeOf(2, away(5));
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    expect(wrapper.find("[data-xray-hero]").classes()).toContain(
      "xray-backdrop",
    );
    const house = wrapper.find('[data-xray-hero] [role="group"].xray-canvas');
    expect(house.exists()).toBe(true);
    expect(house.classes()).not.toContain("xray-backdrop");
  });
});

describe("a row that says what it senses", () => {
  it("carries the device class and draws the sensor by it", async () => {
    // The motion sensor is drawn as one, the way its room would draw it.
    const answer = twelve();
    answer.devices[0] = { ...answer.devices[0]!, device_class: "motion" };
    const motion = /d="([^"]+)"/.exec(icons.icons["motion-sensor"]!.body)![1];

    expect(rowsOf(answer)[0]).toMatchObject({
      id: "motion",
      domain: "binary_sensor",
      device_class: "motion",
    });

    const { hass } = withNoRoom(answer);
    const { wrapper } = await mountPanel(hass, "/xray/no-room");
    await vi.dynamicImportSettled();

    expect(
      wrapper.find("[data-no-room-row=motion] svg path").attributes("d"),
    ).toBe(motion);
  });
});
