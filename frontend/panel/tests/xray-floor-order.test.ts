/**
 * A house whose floors somebody listed from the ground up. The picture puts
 * the highest level on top, the way the overview hands the floors over. A
 * list keeps the order of Home Assistant.
 */
import { enableAutoUnmount } from "@vue/test-utils";
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { XrayReach } from "@spook/shared/websocket/xray-reach";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  homeAssistant,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";

afterEach(() => {
  vi.restoreAllMocks();
});
enableAutoUnmount(afterEach);

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

/** Top down, as the backend sorts them: by level. */
const TOP_DOWN = ["first", "ground", "basement"];
/** As Home Assistant has them: in the order somebody made them. */
const LISTED = ["ground", "first", "basement"];
const LEVELS: Record<string, number> = { first: 1, ground: 0, basement: -1 };

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
  hub: "stick",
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

const roomOn = (floor: string) => `${floor}_room`;
const lampOn = (floor: string) => `${floor}_lamp`;

/** A room with a lamp on each floor, every lamp on the same stick. */
const overview = (): XrayOverview =>
  xrayOverview({
    floors: TOP_DOWN.map((id) => ({
      id,
      name: id,
      level: LEVELS[id]!,
      icon: null,
      outside: false,
      position: LISTED.indexOf(id),
      areas: [roomOn(id)],
    })),
    areas: LISTED.map((id) => ({
      id: roomOn(id),
      name: roomOn(id),
      floor: id,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [lampOn(id)],
    })),
    devices: [
      device("stick", { kind: "hub", hub: null }),
      ...LISTED.map((id) => device(lampOn(id))),
    ],
    no_room: ["stick"],
    counts: {
      floors: 3,
      areas: 3,
      devices: 4,
      things: 4,
      entities: 4,
      hubs: 1,
      no_room: 1,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });

const stick: XrayFocus = {
  entity: null,
  device: {
    ...device("stick", { kind: "hub", hub: null }),
    area: null,
    unavailable_since: null,
    manufacturer: null,
    model: null,
    entities: [],
    entities_elsewhere: [],
    entities_not_shown: 0,
  },
  area: null,
  floor: null,
  way_home: [],
  route: [],
  route_known: false,
  links: [],
  route_sources: [],
  route_tried: [],
  behind: [],
  parts: [],
  others: {},
  signals: [],
  listen_only: false,
  pages: { device: "/config/devices/device/stick", entities: {} },
};

/** One automation that changes every lamp. */
const goodnight: XrayReach = {
  place: {
    kind: "automation",
    id: "automation.goodnight",
    name: "Goodnight",
    edit_url: null,
    off: null,
    blueprint: null,
    unsure: [],
  },
  entities: [],
  devices: Object.fromEntries(
    LISTED.map((id) => [
      lampOn(id),
      { how: ["device"], roles: ["does"], hubs: ["stick"] },
    ]),
  ),
  ways: [],
  calls: [],
  gone_named: [],
  hubs: { stick: 3 },
  not_read: {
    unsure: [],
    disabled: {},
    dashboards_not_loaded: [],
    dashboards_drawn_by_home_assistant: [],
    devices_read_in: [],
    yaml_template_entities_read_for: [],
  },
};

const open = async (path: string): Promise<Wrapper> => {
  const { hass, state, callWS } = homeAssistant();
  state.xray = overview();
  state.xrayImpact.behind.devices = LISTED.map(lampOn);
  state.xrayEnergy = { ...state.xrayEnergy, set_up: true };
  state.xrayAlwaysOn = { ...state.xrayAlwaysOn, set_up: true };
  state.xrayProblems = problemsAnswer({
    places: LISTED.map((id) => ({
      area: roomOn(id),
      floor: id,
      devices: [lampOn(id)],
      fine: 0,
      total: 1,
      repairs: [],
    })),
    devices: Object.fromEntries(
      LISTED.map((id) => [
        lampOn(id),
        {
          name: lampOn(id),
          area: roomOn(id),
          mark: "unreachable" as const,
          unreachable: { at: "2026-12-07T07:20:00Z", exact: true },
          low: null,
          on_battery: false,
          repairs: [],
        },
      ]),
    ),
  });

  const faked = callWS.getMockImplementation()!;
  callWS.mockImplementation((async (message: Record<string, unknown>) => {
    if (message.type === "spook/xray/focus") {
      return stick;
    }
    if (message.type === "spook/xray/reach") {
      return goodnight;
    }
    return faked(message);
  }) as typeof faked);
  return (await mountPanel(hass, path)).wrapper;
};

/** What an attribute says on each element that has it, in the order shown. */
const said = (wrapper: Wrapper, attribute: string): string[] =>
  wrapper
    .findAll(`[${attribute}]`)
    .map((element) => element.attributes(attribute)!);

/** The floor names beside the house, by how high they are drawn. */
const railsOf = (wrapper: Wrapper): string[] =>
  wrapper
    .findAll<HTMLElement>(".xray-rail")
    .map(({ element }) => ({
      name: element.firstChild!.textContent!.trim(),
      top: parseFloat(element.style.top),
    }))
    .sort((one, other) => one.top - other.top)
    .map(({ name }) => name);

describe("floors listed from the ground up", () => {
  it.each([
    "/xray?view=picture",
    "/xray?view=picture&lens=problems",
    "/xray?view=picture&lens=energy",
    "/xray?view=picture&lens=energy&energy=always_on",
    "/xray?view=picture&lens=who_uses",
    "/xray?view=picture&lens=connections",
    "/xray/place/automation.goodnight?view=picture&lens=who_uses",
  ])("has the highest level on top in the picture, %s", async (path) => {
    expect(railsOf(await open(path))).toEqual(TOP_DOWN);
  });

  it("has the highest level on top in the picture of a hub", async () => {
    const wrapper = await open("/xray/device/stick?view=picture&lens=who_uses");

    const tiles = wrapper
      .findAll("[data-xray-hub-tile]")
      .map((tile) => tile.attributes("aria-label"));
    expect(tiles).toEqual(TOP_DOWN.map(lampOn));
  });

  it("keeps the order of Home Assistant in the list of Rooms", async () => {
    const keys = said(await open("/xray?view=list"), "data-key");

    expect(keys.filter((key) => key.startsWith("floor:"))).toEqual(
      LISTED.map((id) => `floor:${id}`),
    );
  });

  it("keeps it in the list of Problems", async () => {
    const wrapper = await open("/xray?view=list&lens=problems");

    expect(said(wrapper, "data-xray-look-list-floor")).toEqual(LISTED);
  });

  it("keeps it in the list of What uses it", async () => {
    const wrapper = await open("/xray?view=list&lens=who_uses");

    expect(
      said(wrapper, "data-xray-uses-row").filter((key) => key !== ""),
    ).toEqual(LISTED.map(roomOn));
  });

  it("keeps it in the list of a hub", async () => {
    const wrapper = await open("/xray/device/stick?view=list&lens=who_uses");

    expect(said(wrapper, "data-xray-hub-device")).toEqual(LISTED.map(lampOn));
  });

  it("keeps it in the list of an automation", async () => {
    const wrapper = await open(
      "/xray/place/automation.goodnight?view=list&lens=who_uses",
    );

    expect(said(wrapper, "data-xray-place-list-room")).toEqual(
      LISTED.map(roomOn),
    );
  });
});
