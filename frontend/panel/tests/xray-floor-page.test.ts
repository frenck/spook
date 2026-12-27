/** One floor through the Connections lens, and the way there from the whole home. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIT_MARGIN } from "../src/composables/pan-zoom";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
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
  behind: [],
  ...overrides,
});

/** Downstairs a coordinator and a plug, upstairs a lamp behind the plug. */
const house = () => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["bedroom"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["hallway"],
      },
    ],
    areas: [
      {
        id: "bedroom",
        name: "Bedroom",
        floor: "up",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["lamp"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["coordinator", "plug"],
      },
    ],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("plug", { name: "Hallway plug" }),
      device("lamp", { name: "Lamp" }),
    ],
    counts: {
      floors: 2,
      areas: 2,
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
      link("plug", "coordinator", { to_home: true, behind: ["plug", "lamp"] }),
      link("lamp", "plug", { behind: ["lamp"] }),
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

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type).length;

/** Holds every answer of `spook/xray/connections` until it is let go. */
const holdConnections = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
) => {
  const answer = callWS.getMockImplementation()!;
  const held: (() => void)[] = [];
  callWS.mockImplementation(async (message) => {
    if (message.type === "spook/xray/connections") {
      await new Promise<void>((release) => held.push(release));
    }
    return answer(message);
  });
  return held;
};

const floorDevices = (wrapper: {
  findAll: (
    selector: string,
  ) => { attributes: (name: string) => string | undefined }[];
}) =>
  wrapper
    .findAll("[data-xray-floor-device]")
    .map((each) => each.attributes("data-xray-floor-device"))
    .sort();

/** The kinds of events that would pan or zoom the picture under the bar. */
const PANS = ["pointerdown", "wheel"] as const;

/** Which events from inside the bar's lenses and views get past the bar. */
const leakingOut = (bar: Element): string[] => {
  const leaked: string[] = [];
  for (const kind of PANS) {
    bar.parentElement!.addEventListener(kind, () => leaked.push(kind));
  }
  for (const control of bar.querySelectorAll(
    "[data-xray-lens], [data-xray-view]",
  )) {
    for (const kind of PANS) {
      control.dispatchEvent(new Event(kind, { bubbles: true }));
    }
  }
  return leaked;
};

describe("asking the backend", () => {
  it("keeps a drag or a wheel on the lenses and views off the picture", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    await flushPromises();

    expect(leakingOut(wrapper.find("[data-xray-bar]").element)).toEqual([]);
  });

  it("asks once for a tick that names the links, devices, floors and areas at once", async () => {
    const fake = house();
    await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    expect(asks(fake.callWS, "spook/xray/connections")).toBe(1);

    // Spook gathers what changed in a moment into one tick.
    fake.tickXray({
      changed: ["links", "devices", "floors", "areas"],
      areas: ["hallway", "bedroom"],
    });
    await flushPromises();

    expect(asks(fake.callWS, "spook/xray/connections")).toBe(2);
  });

  // `entities` too: a device with more entities can take the lead of its
  // twin, and the answer names the devices as the overview draws them.
  it.each(["links", "devices", "floors", "areas", "entities"])(
    "asks again for a tick that names only the %s",
    async (what) => {
      const fake = house();
      await mountPanel(
        fake.hass,
        "/xray/floor/down?view=picture&lens=connections",
      );

      fake.tickXray({ changed: [what], areas: [] });
      await flushPromises();

      expect(asks(fake.callWS, "spook/xray/connections")).toBe(2);
    },
  );

  it("draws the new lead of a twin after a tick of only the entities", async () => {
    // The plug and a Wi-Fi client are one thing. The plug leads, until the
    // client gets more entities and takes the lead.
    const fake = house();
    const overview = fake.state.xray!;
    overview.devices.push(
      device("client", { name: "Hallway plug", twin_of: "plug" }),
    );
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    expect(floorDevices(wrapper)).toEqual(["coordinator", "plug"]);

    overview.devices = overview.devices.map((each) =>
      each.id === "plug"
        ? { ...each, twin_of: "client" }
        : each.id === "client"
          ? { ...each, twin_of: null }
          : each,
    );
    overview.areas.find((area) => area.id === "hallway")!.devices = [
      "coordinator",
      "client",
    ];
    fake.tickXray({ changed: ["entities"], areas: ["hallway"] });
    await flushPromises();

    expect(floorDevices(wrapper)).toEqual(["client", "coordinator"]);
  });

  it("does not ask again for a tick of only what a device says", async () => {
    const fake = house();
    await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    fake.tickXray({ changed: ["states"], areas: [] });
    await flushPromises();

    expect(asks(fake.callWS, "spook/xray/connections")).toBe(1);
  });

  it("asks once more, not once a tick, for ticks while an ask is out", async () => {
    const fake = house();
    await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    const held = holdConnections(fake.callWS);

    for (const what of ["links", "devices", "floors", "areas"]) {
      fake.tickXray({ changed: [what], areas: [] });
      await flushPromises();
    }
    expect(asks(fake.callWS, "spook/xray/connections")).toBe(2);
    held.shift()!();
    await flushPromises();
    // The one out may be from before the last tick: one more, for all four.
    expect(asks(fake.callWS, "spook/xray/connections")).toBe(3);
    held.shift()!();
    await flushPromises();

    expect(asks(fake.callWS, "spook/xray/connections")).toBe(3);
  });

  it.each([
    ["the floor", "/xray/floor/down?view=picture&lens=connections"],
    ["the room", "/xray/area/hallway?view=picture&lens=connections"],
  ])(
    "shows %s as on its way until the answer is in, never as gone",
    async (_, path) => {
      const fake = house();
      const held = holdConnections(fake.callWS);
      const { wrapper } = await mountPanel(fake.hass, path);

      expect(wrapper.find("[data-xray-loading]").exists()).toBe(true);
      expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
      held.shift()!();
      await flushPromises();

      expect(wrapper.find("[data-xray-loading]").exists()).toBe(false);
      expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
      expect(floorDevices(wrapper)).toContain("plug");
    },
  );

  it("says why when the answer did not come, and draws the floor after trying again", async () => {
    const fake = house();
    fake.state.refuseXrayConnections = {
      code: "unknown_error",
      message: "Boom",
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
    fake.state.refuseXrayConnections = undefined;
    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(floorDevices(wrapper)).toEqual(["coordinator", "plug"]);
  });

  it("keeps drawing while the answer for a device that moved is on its way", async () => {
    const fake = house();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const held = holdConnections(fake.callWS);

    // The plug goes upstairs: the overview says so before the answer does,
    // which still has the plug here and its line to the coordinator.
    const areas = fake.state.xray!.areas;
    areas.find((area) => area.id === "hallway")!.devices = ["coordinator"];
    areas.find((area) => area.id === "bedroom")!.devices = ["lamp", "plug"];
    fake.tickXray({ changed: ["devices"], areas: ["hallway", "bedroom"] });
    await flushPromises();
    expect(floorDevices(wrapper)).toEqual(["coordinator"]);
    held.shift()!();
    await flushPromises();

    expect(floorDevices(wrapper)).toEqual(["coordinator"]);
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  });

  it("never paints a late answer of the floor it left over the one it went to", async () => {
    const fake = house();
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    const held = holdConnections(fake.callWS);
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    const downstairs = held.shift()!;

    await router.push("/xray/floor/up?view=picture&lens=connections");
    await flushPromises();
    held.shift()!();
    await flushPromises();
    expect(floorDevices(wrapper)).toEqual(["lamp"]);
    downstairs();
    await flushPromises();

    expect(floorDevices(wrapper)).toEqual(["lamp"]);
  });
});

describe("one floor", () => {
  it("leads from a floor's name on the whole home to that floor", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    const floor = wrapper.find("[data-xray-floor-link=down]");
    expect(floor.attributes("href")).toBe(
      "/xray/floor/down?view=picture&lens=connections",
    );
  });

  it("leads the names of floors to their Rooms page in Rooms", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    expect(wrapper.find("[data-xray-floor-link=down]").attributes("href")).toBe(
      "/xray/floor/down?view=picture",
    );
  });

  it("writes the words of a strip over the lines that cross it, on its own band", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const lines = wrapper.find("[data-xray-floor-lines]").element;
    const words = wrapper.find("[data-xray-floor-strip=above]").element;
    const band = wrapper.find("[data-xray-floor-strip-band=above]").element;
    // The band under the lines, the words over them.
    expect(
      band.compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      lines.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(band.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the devices of the floor, Home Assistant, and what comes in from above", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    expect(
      wrapper
        .findAll("[data-xray-floor-device]")
        .map((each) => each.attributes("data-xray-floor-device"))
        .sort(),
    ).toEqual(["coordinator", "plug"]);
    expect(wrapper.find("[data-xray-floor-home]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-floor-strip=above]").text()).toContain(
      "First floor",
    );
    expect(wrapper.find("[data-xray-floor-strip=above]").text()).toContain(
      "Hallway plug",
    );
    const leans = wrapper.findAll("[data-xray-lean]");
    expect(
      leans.map((each) => each.find("[aria-hidden]:not(svg)").text()),
    ).toEqual(["2"]);
    // The picture is hidden from a screen reader: the count says which link.
    expect(leans[0]!.find(".sr-only").text()).toBe(
      '<component.spook.config_panel.xray.connections.floor.lean_link {"from":"Hallway plug","to":"Coordinator","count":2}>',
    );
  });

  it("keeps Problems on the floor: it has a floor page of its own", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    await wrapper.find("[data-xray-lens=problems]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/floor/down");
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "problems",
    });
  });

  it("keeps Rooms on the floor, without a lens in the address", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    await wrapper.find("[data-xray-lens=rooms]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/floor/down");
    expect(router.currentRoute.value.query).toEqual({ view: "picture" });
  });

  it("keeps Energy on the floor: it has a floor page of its own", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    await wrapper.find("[data-xray-lens=energy]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/floor/down");
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "energy",
    });
  });

  it("says so when the floor is gone", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/attic?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-missing]").exists()).toBe(true);
  });

  it("says once that nothing here tells who leans on whom, and claims nothing", async () => {
    const fake = house();
    fake.state.xrayLinks = {
      links: [
        link("plug", "coordinator", {
          protocol: "bluetooth",
          source: "bluetooth",
          entry_id: "bt",
          to_home: true,
          behind: ["plug"],
          unit: "rssi",
          value: -60,
        }),
      ],
      signals: [],
      sources: [
        {
          protocol: "bluetooth",
          integration: "bluetooth",
          entry_id: "bt",
          title: "Bluetooth",
          problem: null,
          listen_only: [],
        },
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    // Said once: by the ghost, not again in a card or a second sentence.
    expect(side.split("connections.floor.no_trunks>")).toHaveLength(2);
    expect(side).not.toContain("connections.floor.say_unknown>");
    expect(side).not.toContain("connections.side.bluetooth>");
    expect(side).not.toContain("connections.floor.say_none>");
  });

  it("claims nothing carries others only when it knows the way of every device", async () => {
    const fake = house();
    const overview = fake.state.xray!;
    overview.devices.push(device("sensor", { name: "Sensor" }));
    overview.areas
      .find((area) => area.id === "hallway")!
      .devices.push("sensor");
    fake.state.xrayLinks = {
      links: [
        link("plug", "coordinator", { to_home: true, behind: ["plug"] }),
        link("sensor", "plug", {
          protocol: "bluetooth",
          source: "bluetooth",
          entry_id: "bt",
          behind: ["sensor"],
          unit: "rssi",
          value: -60,
        }),
      ],
      signals: [],
      sources: [
        ...fake.state.xrayLinks!.sources,
        {
          protocol: "bluetooth",
          integration: "bluetooth",
          entry_id: "bt",
          title: "Bluetooth",
          problem: null,
          listen_only: [],
        },
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    expect(side).toContain("connections.floor.say_unknown>");
    expect(side).not.toContain("connections.floor.say_none>");
  });

  it("knows the way of a part by the device it is part of", async () => {
    const fake = house();
    const overview = fake.state.xray!;
    const plug = overview.devices.find((each) => each.id === "plug")!;
    overview.devices.push(
      device("socket", {
        name: "Socket",
        integration: plug.integration,
        part_of: "plug",
      }),
    );
    overview.areas
      .find((area) => area.id === "hallway")!
      .devices.push("socket");
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      links: [link("plug", "coordinator", { to_home: true, behind: ["plug"] })],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    // The socket talks over the plug's radio, whose way is known.
    const side = wrapper.find("[data-xray-connections-side]").text();
    expect(side).toContain("connections.floor.say_none>");
    expect(side).not.toContain("connections.floor.say_unknown>");
  });

  it("names the device here a busy line from upstairs comes in through", async () => {
    const fake = house();
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      links: [
        link("lamp", "coordinator", {
          to_home: true,
          behind: ["lamp", "plug"],
        }),
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    expect(side).toContain(
      'connections.floor.say_in_above {"device":"Coordinator","count":2}>',
    );
  });

  it("wraps the strip's words to a narrow box, and lays the floor out around them", async () => {
    // Happy DOM lays nothing out: the box gets a width, what wraps a height,
    // and the observers fire when the test says so.
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const BOX = 400;
    const WRAPPED = 120;
    // Own getters on HTMLElement, put back as they were after: Happy DOM
    // keeps its own on a prototype further up.
    const prototype = HTMLElement.prototype;
    const stubbed = ["clientWidth", "clientHeight", "offsetHeight"] as const;
    const own = stubbed.map((name) =>
      Object.getOwnPropertyDescriptor(prototype, name),
    );
    const stub = (name: string, get: (this: HTMLElement) => number) =>
      Object.defineProperty(prototype, name, { configurable: true, get });
    stub("clientWidth", () => BOX);
    stub("clientHeight", () => 600);
    stub("offsetHeight", function () {
      return this.matches("[data-xray-floor-strip], [data-xray-floor-measure]")
        ? WRAPPED
        : 0;
    });

    try {
      // More rooms downstairs, so the floor is wider than the box.
      const fake = house();
      const overview = fake.state.xray!;
      for (const room of ["kitchen", "living", "study"]) {
        overview.floors.find((each) => each.id === "down")!.areas.push(room);
        overview.areas.push({
          id: room,
          name: room,
          floor: "down",
          icon: null,
          outside: false,
          outside_from: null,
          devices: [`${room}-lamp`],
        });
        overview.devices.push(device(`${room}-lamp`));
      }
      const { wrapper } = await mountPanel(
        fake.hass,
        "/xray/floor/down?view=picture&lens=connections",
      );

      const lines = () => wrapper.find("[data-xray-floor-lines]");
      const roomTop = () =>
        Number.parseFloat(
          wrapper
            .find("[data-xray-floor-room=hallway]")
            .attributes("style")!
            .match(/top: ([\d.]+)px/)![1]!,
        );
      const height = () => Number(lines().attributes("height"));
      const topBefore = roomTop();
      const heightBefore = height();

      for (const observer of observers) {
        observer();
      }
      await flushPromises();
      // Measuring lays the floor out again, which shows new strips to measure.
      for (const observer of observers) {
        observer();
      }
      await flushPromises();

      expect(roomTop()).toBeGreaterThan(topBefore);
      expect(height()).toBeGreaterThan(heightBefore);

      // Wide enough that it opens at its smallest, and pans.
      const width = Number(lines().attributes("width"));
      expect((BOX - 2 * FIT_MARGIN) / width).toBeLessThan(11 / 13);

      const view = () => {
        const transform = wrapper
          .find("[data-xray-world]")
          .attributes("style")!
          .match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/)!;
        return { x: Number(transform[1]), scale: Number(transform[3]) };
      };
      const strip = () => wrapper.find("[data-xray-floor-strip=above]");
      const pixels = (style: string, name: string) =>
        Number.parseFloat(
          style.match(new RegExp(`(?:^|;)\\s*${name}: ([-\\d.]+)px`))![1]!,
        );
      const words = () => {
        const style = strip().find("span").attributes("style")!;
        return pixels(style, "width");
      };
      // Where the words end, in the box: the strip's start, its padding,
      // the arrow and the words, scaled and moved like the picture.
      const end = () => {
        const style = strip().attributes("style")!;
        const { x, scale } = view();
        return (
          x +
          (pixels(style, "left") +
            pixels(style, "padding-inline-start") +
            30 +
            words()) *
            scale
        );
      };

      const wrapsTo = words();
      expect(wrapsTo).toBeGreaterThan(0);
      expect(end()).toBeLessThanOrEqual(BOX);

      // Panning slides the words along, it never wraps them again.
      const before = view().x;
      await wrapper
        .find("[data-xray-world]")
        .trigger("wheel", { deltaX: 150, deltaY: 0 });
      await flushPromises();
      expect(view().x).toBeLessThan(before);
      expect(words()).toBe(wrapsTo);
      expect(end()).toBeLessThanOrEqual(BOX);
    } finally {
      stubbed.forEach((name, index) => {
        const descriptor = own[index];
        if (descriptor) {
          Object.defineProperty(prototype, name, descriptor);
        } else {
          delete (prototype as unknown as Record<string, unknown>)[name];
        }
      });
      vi.unstubAllGlobals();
    }
  });

  it("names a bridge that only says whether it reaches its devices, and keeps what the rest says", async () => {
    const fake = house();
    const overview = fake.state.xray!;
    overview.devices.push(
      device("bulb", { name: "Bulb", integration: "hue", hub: null }),
    );
    overview.areas.find((area) => area.id === "hallway")!.devices.push("bulb");
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      signals: [
        {
          device: "bulb",
          node: "mac-bulb",
          protocol: "zigbee",
          source: "hue",
          entry_id: "hue-entry",
          strength: null,
          value: null,
          unit: null,
          rssi: null,
          measured: { at: "2026-12-05T10:00:00Z", exact: true },
          status: "reached",
        },
      ],
      sources: [
        ...fake.state.xrayLinks!.sources,
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    // The bulb is the bridge's part, said by its name: the rest stays known.
    expect(side).toContain(
      'connections.floor.say_reach_only {"by":"Hue Bridge","count":1}>',
    );
    expect(side).not.toContain("connections.floor.say_unknown>");
  });

  it("says only the bridge's word on a floor where nothing says which way", async () => {
    const fake = house();
    const overview = fake.state.xray!;
    // Only the bulb talks here: the rest of the floor talks over nothing.
    for (const device of overview.devices) {
      device.integration = "demo";
    }
    overview.devices.push(
      device("bulb", { name: "Bulb", integration: "hue", hub: null }),
    );
    overview.areas.find((area) => area.id === "hallway")!.devices.push("bulb");
    fake.state.xrayLinks = {
      links: [],
      signals: [
        {
          device: "bulb",
          node: "mac-bulb",
          protocol: "zigbee",
          source: "hue",
          entry_id: "hue-entry",
          strength: null,
          value: null,
          unit: null,
          rssi: null,
          measured: { at: "2026-12-05T10:00:00Z", exact: true },
          status: "reached",
        },
      ],
      sources: [
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    expect(side).toContain(
      'connections.floor.say_reach_only {"by":"Hue Bridge","count":1}>',
    );
    // The bridge tells whether it reaches a device, never how well.
    expect(side).not.toContain("connections.floor.no_trunks>");
  });

  it("still says why on a floor where nothing talks over a network I read", async () => {
    const fake = house();
    for (const device of fake.state.xray!.devices) {
      device.integration = "demo";
    }
    fake.state.xrayLinks = { links: [], signals: [], sources: [] };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    // Nothing here is heard either: never that the networks say how well.
    expect(side).toContain("connections.floor.say_unknown>");
    expect(side).not.toContain("connections.floor.no_trunks>");
  });

  it("never says how well next to a bridge's word and a network not loaded", async () => {
    const fake = house();
    const overview = fake.state.xray!;
    for (const device of overview.devices) {
      device.integration = "demo";
    }
    overview.devices.push(
      device("bulb", { name: "Bulb", integration: "hue", hub: null }),
      device("plug", { name: "Plug", integration: "zha", hub: null }),
    );
    overview.areas
      .find((area) => area.id === "hallway")!
      .devices.push("bulb", "plug");
    fake.state.xrayLinks = {
      links: [],
      signals: [
        {
          device: "bulb",
          node: "mac-bulb",
          protocol: "zigbee",
          source: "hue",
          entry_id: "hue-entry",
          strength: null,
          value: null,
          unit: null,
          rssi: null,
          measured: { at: "2026-12-05T10:00:00Z", exact: true },
          status: "reached",
        },
      ],
      sources: [
        {
          protocol: "zigbee",
          integration: "zha",
          entry_id: "zha-entry",
          title: "Zigbee",
          problem: "not_loaded",
          listen_only: [],
        },
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const side = wrapper.find("[data-xray-connections-side]").text();
    // The plug is on a network that says nothing now, the bulb only has the
    // bridge's word: nothing here says how well.
    expect(side).toContain("connections.floor.say_unknown>");
    expect(side).not.toContain("connections.floor.no_trunks>");
    expect(side).toContain(
      'connections.floor.say_reach_only {"by":"Hue Bridge","count":1}>',
    );
  });

  it("lists the floor's weak ways in, beside its own words", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=list&lens=connections",
    );

    expect(wrapper.find("[data-xray-connections-side]").text()).toContain(
      "Ground floor",
    );
  });
});

describe("the frame of a floor", () => {
  const FLOOR = "/xray/floor/down?view=picture&lens=connections";

  const mounted = async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, FLOOR);
    await flushPromises();
    return wrapper;
  };

  /** Where the picture moved to, as its transform says. */
  const transformOf = (wrapper: Awaited<ReturnType<typeof mounted>>) =>
    (wrapper.find("[data-xray-world]").element as HTMLElement).style.transform;

  it("keeps the legend, More and the zoom off the picture, in a frame of their own", async () => {
    const wrapper = await mounted();

    const frame = wrapper.find("[data-xray-floor-frame]");
    expect(frame.exists()).toBe(true);
    expect(frame.element.closest("[tabindex]")).toBeNull();
    expect(frame.find("ul").exists()).toBe(true);
    expect(frame.find("[data-xray-frame-controls]").exists()).toBe(true);
    // Nothing floats on the cards at rest: the zoom is in the frame too.
    const box = wrapper.find("[data-xray-world]").element.parentElement!;
    expect(box.querySelectorAll(".xray-float")).toHaveLength(0);
  });

  it("still pans and zooms by keyboard from a button in the frame", async () => {
    const wrapper = await mounted();

    const before = transformOf(wrapper);
    const button = wrapper.find("[data-xray-floor-frame] button");
    expect(button.exists()).toBe(true);
    await button.trigger("keydown", { key: "ArrowLeft" });

    expect(transformOf(wrapper)).not.toBe(before);
  });

  it("lets go of a pan when the pointer comes up over the frame", async () => {
    const wrapper = await mounted();

    const pointer = (type: string, x: number) =>
      new PointerEvent(type, {
        pointerId: 1,
        clientX: x,
        clientY: 0,
        button: 0,
        pointerType: "mouse",
        bubbles: true,
      });
    const box = wrapper.find("[data-xray-world]").element.parentElement!;
    const before = transformOf(wrapper);
    box.dispatchEvent(pointer("pointerdown", 0));
    wrapper
      .find("[data-xray-floor-frame] ul")
      .element.dispatchEvent(pointer("pointerup", 0));
    box.dispatchEvent(pointer("pointermove", 40));
    await flushPromises();

    expect(transformOf(wrapper)).toBe(before);
  });

  it("keeps the legend and the controls on one row on a desktop", async () => {
    const wrapper = await mounted();

    // In the row, the zoom would wrap the legend: it floats in the corner
    // of the picture, as on the room picture, and More keeps its width.
    const frame = wrapper.find("[data-xray-floor-frame]");
    expect(frame.classes()).toContain("lg:flex-nowrap");
    expect(frame.find("[data-xray-frame-zoom]").classes()).toContain(
      "lg:absolute",
    );
    expect(frame.find("[data-xray-frame-controls]").classes()).toContain(
      "lg:contents",
    );
  });

  it("leaves the legend's explanations out on a phone", async () => {
    const wrapper = await mounted();

    const explained = wrapper.findAll(
      "[data-xray-floor-frame] [data-xray-legend-text]",
    );
    expect(explained.length).toBeGreaterThan(0);
    for (const text of explained) {
      expect(text.classes()).toContain("max-sm:hidden");
    }
  });

  it("grows the picture with its frame on a short phone, like the room picture", async () => {
    const wrapper = await mounted();

    // The canvas keeps 360 pixels and the frame sits under it: a fixed
    // height would squeeze the canvas, or run the frame into the side.
    const pane = wrapper.find("[data-xray-floor-frame]").element.parentElement!;
    expect(pane.classList).toContain("min-h-[85dvh]");
    expect(pane.classList).not.toContain("h-[70dvh]");
    const box = wrapper.find("[data-xray-world]").element.parentElement!;
    expect(box.classList).toContain("min-h-90");
  });
});

describe("the zoom of a floor", () => {
  const FLOOR = "/xray/floor/down?view=picture&lens=connections";

  /** Measures everything again, as after something changed size. */
  let measureAgain = () => {};
  /** What the box and the frame measure; happy-dom lays nothing out. */
  const sizes = { width: 400, box: 200, frame: 44 };
  /**
   * A desktop, measured at once: the zoom floats while it is drawn
   * floating, 42 by 106, like a browser says from lg.
   */
  const desktop = (width: number, height: number) => {
    Object.assign(sizes, { width, box: height, frame: 44 });
    const measures: (() => void)[] = [];
    measureAgain = () => {
      for (const measure of measures) {
        measure();
      }
    };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly measure: () => void) {
          measures.push(measure);
        }
        observe() {
          this.measure();
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => sizes.width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => sizes.box,
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.matches("[data-xray-frame-zoom]")) {
          return 106;
        }
        return this.matches("[data-xray-floor-frame]") ? sizes.frame : 60;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches("[data-xray-frame-zoom]") ? 42 : 0;
      },
    );
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element: Element) =>
        ({
          position: element.classList.contains("lg:absolute")
            ? "absolute"
            : "static",
        }) as CSSStyleDeclaration,
    );
  };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mounted = async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, FLOOR);
    await flushPromises();
    measureAgain();
    await flushPromises();
    const frame = () => wrapper.find("[data-xray-floor-frame]");
    const zoom = () => frame().find("[data-xray-frame-zoom]");
    return { wrapper, frame, zoom };
  };

  it("floats the zoom in its corner while every card ends above it", async () => {
    desktop(400, 5000);
    const { frame, zoom } = await mounted();

    expect(frame().attributes("data-zoom-docked")).toBeUndefined();
    expect(zoom().classes()).toContain("lg:absolute");
  });

  it("docks the zoom in the frame's row when a card at rest reaches its corner", async () => {
    // Short: the hallway runs on under the corner.
    desktop(400, 200);
    const { frame, zoom } = await mounted();

    expect(frame().attributes("data-zoom-docked")).toBe("true");
    expect(zoom().classes()).not.toContain("lg:absolute");
    expect(zoom().classes()).not.toContain("lg:flex-col");
  });

  it("keeps the zoom docked once its corner is free, and while a person pans", async () => {
    desktop(400, 200);
    const { wrapper, frame } = await mounted();
    expect(frame().attributes("data-zoom-docked")).toBe("true");

    // Docked, the frame is 14 taller and the box 14 shorter: the zoom left
    // the corner, nothing is under it. It stays docked.
    Object.assign(sizes, { box: 186, frame: 58 });
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-zoom-docked")).toBe("true");

    // Panned away from the hallway and zoomed out, the corner would be
    // free as well: where the zoom goes is the floor at rest's to say.
    const canvas = wrapper.find("[data-xray-world]").element.parentElement!;
    canvas.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    canvas.dispatchEvent(
      new KeyboardEvent("keydown", { key: "-", bubbles: true }),
    );
    canvas.dispatchEvent(
      new KeyboardEvent("keydown", { key: "-", bubbles: true }),
    );
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-zoom-docked")).toBe("true");
  });

  it("keeps the zoom where it is while panned, also when the window is resized", async () => {
    desktop(400, 200);
    const { wrapper, frame } = await mounted();
    expect(frame().attributes("data-zoom-docked")).toBe("true");

    const canvas = wrapper.find("[data-xray-world]").element.parentElement!;
    canvas.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    await flushPromises();

    // Wider and taller while panned: at rest the hallway would end far
    // above the corner. The zoom waits until the picture is back.
    Object.assign(sizes, { width: 1400, box: 5000, frame: 58 });
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-zoom-docked")).toBe("true");

    // Back at rest, it is judged again, on the zoom floating.
    await frame().find("[data-xray-frame-fit]").trigger("click");
    await flushPromises();
    Object.assign(sizes, { frame: 44 });
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-zoom-docked")).toBeUndefined();
  });

  it("judges the zoom again at another width", async () => {
    desktop(400, 200);
    const { frame } = await mounted();
    expect(frame().attributes("data-zoom-docked")).toBe("true");

    // Wider and taller: the hallway ends far above the corner now.
    Object.assign(sizes, { width: 1400, box: 5000, frame: 58 });
    measureAgain();
    await flushPromises();
    Object.assign(sizes, { frame: 44 });
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-zoom-docked")).toBeUndefined();
  });
});

describe("devices on no floor behind a hub on this one", () => {
  /** A Hue Bridge in the hallway, and a bulb behind it in a garden on no floor. */
  const garden = () => {
    const fake = house();
    const overview = fake.state.xray!;
    overview.devices.push(
      device("bridge", { name: "Hue Bridge", kind: "hub", integration: "hue" }),
      device("bulb", {
        name: "Garden bulb",
        integration: "hue",
        hub: "bridge",
      }),
    );
    overview.areas
      .find((area) => area.id === "hallway")!
      .devices.push("bridge");
    overview.areas.push({
      id: "garden",
      name: "Garden",
      floor: null,
      icon: null,
      outside: true,
      outside_from: null,
      devices: ["bulb"],
    });
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      signals: [
        {
          device: "bulb",
          node: "mac-bulb",
          protocol: "zigbee",
          source: "hue",
          entry_id: "hue-entry",
          strength: null,
          value: null,
          unit: null,
          rssi: null,
          measured: { at: "2026-12-05T10:00:00Z", exact: true },
          status: "reached",
        },
      ],
      sources: [
        ...fake.state.xrayLinks!.sources,
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    return fake;
  };

  it("points at the whole home for what the hub says of them, never at their floor", async () => {
    const { hass } = garden();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const hit = wrapper
      .findAll("[data-xray-line-hit]")
      .find((each) =>
        each.attributes("data-xray-line-hit")!.includes("loose"),
      )!;
    await hit.trigger("keydown", { key: "Enter" });
    const facts = wrapper.find("[data-xray-line-card-facts]").text();

    expect(facts).toContain("xray.connections.line.folded_reached");
    // What a screen reader hears says the same.
    expect(hit.attributes("aria-label")).toContain(
      "xray.connections.line.folded_reached",
    );
    expect(facts).toContain("xray.connections.line.folded_home");
    expect(facts).not.toContain("xray.connections.line.folded_floor");
  });

  it("says lines here connect with them, never which way they go", async () => {
    const { hass } = garden();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const loose = wrapper.find("[data-xray-floor-loose]").text();
    expect(loose).toContain("xray.connections.floor.lines_there");
    expect(loose).not.toContain("xray.connections.floor.goes_on");
  });
});

describe("two bulbs upstairs behind a hub on this floor", () => {
  /** Hue says one is heard one way only, the other has trouble: no reading. */
  const upstairs = () => {
    const fake = house();
    const overview = fake.state.xray!;
    overview.devices.push(
      device("bridge", { name: "Hue Bridge", kind: "hub", integration: "hue" }),
      device("bulb_one_way", {
        name: "Landing bulb",
        integration: "hue",
        hub: "bridge",
      }),
      device("bulb_issue", {
        name: "Bedside bulb",
        integration: "hue",
        hub: "bridge",
      }),
    );
    overview.areas
      .find((area) => area.id === "hallway")!
      .devices.push("bridge");
    overview.areas
      .find((area) => area.id === "bedroom")!
      .devices.push("bulb_one_way", "bulb_issue");
    const said = (
      device: string,
      status: "one_way" | "issue",
      strength: "weak" | null,
    ) => ({
      device,
      node: `mac-${device}`,
      protocol: "zigbee",
      source: "hue",
      entry_id: "hue-entry",
      strength,
      value: null,
      unit: null,
      rssi: null,
      measured: { at: "2026-12-05T10:00:00Z", exact: true },
      status,
    });
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      // As `hue.py` says them: one way is weak by its word, trouble is
      // no strength at all.
      signals: [
        said("bulb_one_way", "one_way", "weak"),
        said("bulb_issue", "issue", null),
      ],
      sources: [
        ...fake.state.xrayLinks!.sources,
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    return fake;
  };

  it("never calls their bridge's word a weak reading, whatever word wins", async () => {
    const { hass } = upstairs();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const hit = wrapper
      .findAll("[data-xray-line-hit]")
      .find((each) =>
        each.attributes("data-xray-line-hit")!.includes("through_hub"),
      )!;
    await hit.trigger("keydown", { key: "Enter" });
    const facts = wrapper.find("[data-xray-line-card-facts]").text();

    // Folded, the trouble of one wins the word, the weak of the other the
    // strength: that weak is still the bridge's word, never a reading.
    expect(facts).toContain("xray.connections.line.folded_issue");
    expect(facts).not.toContain("xray.connections.line.strength.weak");
    expect(facts).not.toContain("xray.connections.line.hub_weak_folded");
    expect(hit.attributes("aria-label")).not.toContain(
      "xray.connections.line.strength.weak",
    );
  });
});

describe("a bulb upstairs its bridge only has a last word of", () => {
  /** Home Assistant lost the Hue Bridge: its word on a bulb is from before. */
  const lostBridge = () => {
    const fake = house();
    const overview = fake.state.xray!;
    overview.devices.push(
      device("bridge", { name: "Hue Bridge", kind: "hub", integration: "hue" }),
      device("bulb_before", {
        name: "Landing bulb",
        integration: "hue",
        hub: "bridge",
      }),
      device("bulb_now", {
        name: "Bedside bulb",
        integration: "hue",
        hub: "bridge",
      }),
    );
    overview.areas
      .find((area) => area.id === "hallway")!
      .devices.push("bridge");
    overview.areas
      .find((area) => area.id === "bedroom")!
      .devices.push("bulb_before", "bulb_now");
    const said = (
      device: string,
      status: "reached" | "issue",
      at: string | null,
    ) => ({
      device,
      node: `mac-${device}`,
      protocol: "zigbee",
      source: "hue",
      entry_id: "hue-entry",
      strength: null,
      value: null,
      unit: null,
      rssi: null,
      measured: { at, exact: at !== null },
      status,
    });
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      // The trouble is the last word of before, reached is said now.
      signals: [
        said("bulb_before", "issue", null),
        said("bulb_now", "reached", "2026-12-05T10:00:00Z"),
      ],
      sources: [
        ...fake.state.xrayLinks!.sources,
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    return fake;
  };

  it("says the word that wins is the last it said, folded as on the whole home", async () => {
    const { hass } = lostBridge();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );

    const hit = wrapper
      .findAll("[data-xray-line-hit]")
      .find((each) =>
        each.attributes("data-xray-line-hit")!.includes("through_hub"),
      )!;
    await hit.trigger("keydown", { key: "Enter" });
    const facts = wrapper.find("[data-xray-line-card-facts]").text();

    expect(facts).toContain("xray.connections.line.folded_issue");
    expect(facts).toContain("xray.focus.route.reach_last");
    expect(hit.attributes("aria-label")).toContain(
      "xray.focus.route.reach_last",
    );
  });
});

describe("the focus on the page of one floor", () => {
  /** The ground floor emptied into the first floor, or removed. */
  const changed = (home: XrayOverview, how: "empty" | "gone"): XrayOverview => {
    if (how === "gone") {
      return {
        ...home,
        floors: home.floors.filter((floor) => floor.id !== "down"),
        areas: home.areas.map((area) =>
          area.floor === "down" ? { ...area, floor: null } : area,
        ),
      };
    }

    return {
      ...home,
      floors: home.floors.map((floor) => ({
        ...floor,
        areas: floor.id === "down" ? [] : ["bedroom", "hallway"],
      })),
      areas: home.areas.map((area) => ({ ...area, floor: "up" })),
    };
  };

  it.each([
    ["its last area leaves", "empty", "[data-xray-floor-empty] h2"],
    ["it is removed", "gone", "[data-xray-missing] h2"],
  ] as const)(
    "moves to the title of what is left when %s while the page has it",
    async (_what, how, title) => {
      const fake = house();
      const { wrapper } = await mountPanel(
        fake.hass,
        "/xray/floor/down?view=list&lens=connections",
      );
      await flushPromises();
      // The switch between picture and list goes with what it switches.
      const row = wrapper.find("[data-xray-views] a");
      (row.element as HTMLElement).focus();
      expect(document.activeElement).toBe(row.element);

      fake.state.xray = changed(fake.state.xray!, how);
      fake.tickXray({ changed: ["areas", "floors"], areas: [] });
      await flushPromises();

      expect(wrapper.find(title).exists()).toBe(true);
      expect(document.activeElement).toBe(wrapper.find(title).element);
    },
  );

  it("keeps it on the picture while the floor's new connections are on their way", async () => {
    const fake = house();
    // The answer for the changed home comes after the overview does.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const answer = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (holding && message.type === "spook/xray/connections") {
        await held;
      }
      return answer(message);
    }) as typeof answer);
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    await flushPromises();
    const room = wrapper.find(
      '[data-xray-floor] a[href^="/xray/area/hallway"]',
    );
    (room.element as HTMLElement).focus();
    expect(document.activeElement).toBe(room.element);

    holding = true;
    fake.state.xray = changed(fake.state.xray!, "empty");
    fake.tickXray({ changed: ["areas", "floors"], areas: [] });
    await flushPromises();

    // The room is gone from the picture, the picture is still there.
    expect(room.element.isConnected).toBe(false);
    const canvas = wrapper.find('[data-xray-floor] .xray-canvas[tabindex="0"]');
    expect(document.activeElement).toBe(canvas.element);

    release();
    await flushPromises();

    const title = wrapper.find("[data-xray-floor-empty] h2");
    expect(title.exists()).toBe(true);
    expect(document.activeElement).toBe(title.element);
  });
});
