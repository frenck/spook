/** One device under the What uses it lens of X-ray. */
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import type { XrayImpactPlace } from "@spook/shared/websocket/xray-impact";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { icons } from "@iconify-json/mdi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const overviewDevice = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "device",
  integration: "test",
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

const place = (
  id: string,
  overrides: Partial<XrayImpactPlace> = {},
): XrayImpactPlace => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  edit_url: null,
  off: null,
  blueprint: null,
  device: false,
  entities: [],
  through: [],
  unsure: [],
  roles: [],
  ...overrides,
});

/** A motion sensor on the landing, with a lamp and a switch beside it. */
const FOCUS: XrayFocus = {
  entity: null,
  device: {
    ...overviewDevice("motion", {
      name: "Stair motion",
      domain: "binary_sensor",
    }),
    area: "landing",
    unavailable_since: null,
    manufacturer: "Aqara",
    model: "Motion Sensor P1",
    entities: [],
    entities_elsewhere: [],
    entities_not_shown: 0,
  },
  area: { id: "landing", name: "Landing", floor: null, icon: null, things: 3 },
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
  pages: { device: "/config/devices/device/motion", entities: {} },
};

const home = () => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    areas: [
      {
        id: "landing",
        name: "Landing",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["motion", "lamp", "switch"],
      },
    ],
    devices: [
      overviewDevice("motion", { name: "Stair motion" }),
      overviewDevice("lamp"),
      overviewDevice("switch"),
    ],
  });
  fake.state.xrayImpact.uses.automation = [
    place("automation.night", {
      name: "Stair lights at night",
      roles: ["starts", "checks", "does"],
      device: true,
      edit_url: "/config/automation/edit/night",
    }),
    place("automation.odd", { name: "Odd steps", device: true }),
  ];
  fake.state.xrayImpact.uses.script = [
    place("script.path", {
      name: "Night path",
      roles: ["checks"],
      through: [{ kind: "area", id: "landing", name: "Landing" }],
      off: "switched_off",
    }),
  ];
  fake.state.xrayImpact.uses.group = [place("motions", { device: true })];
  fake.state.xrayImpact.uses.dashboard = [
    place("home", { roles: ["shows"], device: true }),
  ];

  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
    message.type === "spook/xray/focus"
      ? structuredClone(FOCUS)
      : faked(message)) as typeof faked);
  return fake;
};

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type).length;

const PAGE = "/xray/device/motion?view=list&lens=who_uses";

describe("one device under the What uses it lens", () => {
  it("offers only the lenses with a page for a device", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper
        .findAll("[data-xray-lens]")
        .map((lens) => lens.attributes("data-xray-lens")),
    ).toEqual(["rooms", "who_uses", "problems"]);
  });

  it("shows the walk home for a lens without a device page, the way a room does", async () => {
    const { hass, callWS } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/motion?lens=energy",
    );

    expect(wrapper.find("[data-xray-impact]").exists()).toBe(false);
    expect(
      wrapper.find("[data-xray-lens=rooms]").attributes("aria-current"),
    ).toBe("page");
    // Rooms pays nothing for it.
    expect(asks(callWS, "spook/xray/impact")).toBe(0);
  });

  it("asks what uses the device, again on a tick that changes it", async () => {
    const { hass, callWS, tickXray } = home();
    await mountPanel(hass, PAGE);
    expect(asks(callWS, "spook/xray/impact")).toBe(1);
    expect(
      callWS.mock.calls.find(
        ([message]) => message.type === "spook/xray/impact",
      )![0].device_id,
    ).toBe("motion");

    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/impact")).toBe(1);

    tickXray({ changed: ["usages"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/impact")).toBe(2);
  });

  it("groups the places in a fixed order, each once", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const groups = wrapper.findAll("[data-xray-impact-group]");
    expect(
      groups.map((group) => group.attributes("data-xray-impact-group")),
    ).toEqual(["starts", "checks", "shows", "builds", "names"]);
    // Starts, checks and acts on it: one place, under Starts only.
    expect(
      wrapper.findAll("[data-xray-impact-place='automation.night']"),
    ).toHaveLength(1);
    expect(
      wrapper.find("[data-xray-impact-place='automation.night']").text(),
    ).toContain("xray.uses.device.also");
    expect(
      wrapper.find("[data-xray-impact-place='automation.odd']").text(),
    ).toContain("xray.uses.device.how_unknown");
  });

  it("counts a place with three roles once beside it too", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-impact-kind=automation]").text()).toMatch(
      /^2/,
    );
    expect(wrapper.find("[data-xray-impact-sure]").text()).toContain(
      'xray.uses.device.sure {"count":5}',
    );
  });

  it("opens an automation on its own page in X-ray, the lens and view kept", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    // Its editor is a button on that page, not this row.
    const night = wrapper.find("[data-xray-impact-place='automation.night']");
    expect(night.element.tagName).toBe("A");
    expect(night.attributes("href")).toContain("/xray/place/automation.night");
    expect(night.attributes("href")).toContain("lens=who_uses");
    expect(night.attributes("href")).toContain("view=list");
    // Also one without an editor: its page in X-ray is there all the same.
    expect(
      wrapper
        .find("[data-xray-impact-place='automation.odd']")
        .attributes("href"),
    ).toContain("/xray/place/automation.odd");
  });

  it("opens a script on its own page in X-ray", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper.find("[data-xray-impact-place='script.path']").attributes("href"),
    ).toContain("/xray/place/script.path");
  });

  it("keeps a scene, group or dashboard going to Home Assistant", async () => {
    const { hass, state } = home();
    state.xrayImpact.uses.scene = [
      place("evening", {
        device: true,
        edit_url: "/config/scene/edit/evening",
      }),
    ];
    state.xrayImpact.uses.group = [
      place("motions", { device: true, edit_url: "/config/helpers" }),
    ];
    state.xrayImpact.uses.dashboard = [
      place("home", {
        roles: ["shows"],
        device: true,
        edit_url: "/home/0?edit=1",
      }),
    ];
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper.find("[data-xray-impact-place=evening]").attributes("href"),
    ).toBe("/config/scene/edit/evening");
    expect(
      wrapper.find("[data-xray-impact-place=motions]").attributes("href"),
    ).toBe("/config/helpers");
    expect(
      wrapper.find("[data-xray-impact-place=home]").attributes("href"),
    ).toBe("/home/0?edit=1");
  });

  it("keeps a place without a page in Home Assistant as plain text", async () => {
    const { hass, state } = home();
    state.xrayImpact.uses.template = [place("sum", { device: true })];
    const { wrapper } = await mountPanel(hass, PAGE);

    // Never a link to nowhere.
    expect(wrapper.find("[data-xray-impact-place=sum]").element.tagName).toBe(
      "DIV",
    );
  });

  it("says a place that is switched off, and one reached through its room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const path = wrapper.find("[data-xray-impact-place='script.path']");
    expect(path.attributes("data-off")).toBe("switched_off");
    expect(path.text()).toContain("xray.uses.device.off.switched_off");
    expect(path.text()).toContain("xray.uses.device.how.through");
  });

  it("draws the one step through its room on the line in the picture", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/motion?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-impact-canvas]").exists()).toBe(true);
    expect(
      wrapper.findAll(".xray-impact-step").map((step) => step.text()),
    ).toEqual([
      '<component.spook.config_panel.xray.uses.device.way.area {"name":"Landing"}>',
    ]);
  });

  it("says what it could not read as about the whole home, not this device", async () => {
    const { hass, state } = home();
    state.xrayImpact.not_read.unsure = [
      {
        kind: "automation",
        id: "vacation",
        name: "Vacation lights",
        unsure: ["template"],
      },
    ];
    const { wrapper } = await mountPanel(hass, PAGE);

    const doubts = wrapper.find(
      "[data-xray-impact-side] [data-xray-uses-doubts]",
    );
    expect(doubts.text()).toContain("xray.uses.device.home_title");
    expect(doubts.text()).toContain("xray.uses.device.home_lead");
    // Never a line to it: nobody knows it uses this device.
    expect(wrapper.find("[data-xray-impact-place=vacation]").exists()).toBe(
      false,
    );
  });

  it("shows a place it is sure of here once, as a row, not as a doubt too", async () => {
    const { hass, state } = home();
    // Sure it uses the device through its room, unsure of the rest of it.
    state.xrayImpact.not_read.unsure = [
      {
        kind: "script",
        id: "script.path",
        name: "Night path",
        unsure: ["worked_out_when_it_runs"],
      },
    ];
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper.findAll("[data-xray-impact-place='script.path']"),
    ).toHaveLength(1);
    // Nothing left to doubt here: the block is not drawn.
    expect(
      wrapper.find("[data-xray-impact-side] [data-xray-uses-doubts]").exists(),
    ).toBe(false);
  });

  it("draws the line to a place that is switched off as quiet as its row", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/motion?view=picture&lens=who_uses",
    );
    await flushPromises();

    const offLines = wrapper
      .findAll(".xray-impact-line[data-off]")
      .map((line) => line.attributes("data-off"));
    expect(offLines).toEqual(["switched_off"]);
  });

  it("names a dashboard the way the sidebar does, not by its address", async () => {
    const { hass, state } = home();
    state.xrayImpact.uses.dashboard = [
      place("lovelace", { name: "lovelace", roles: ["shows"], device: true }),
    ];
    hass.panels = {
      lovelace: {
        component_name: "lovelace",
        title: "Overview",
        url_path: "lovelace",
      } as (typeof hass.panels)[string],
    };
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-impact-place=lovelace]").text()).toContain(
      "Overview",
    );
  });

  it("does not draw the device again as its own neighbour when a twin is opened", async () => {
    const { hass, state, callWS } = home();
    // The opened one is the twin; its leader, the lamp, is the same thing.
    state.xray.devices.find((device) => device.id === "motion")!.twin_of =
      "lamp";
    const faked = callWS.getMockImplementation()!;
    callWS.mockImplementation((async (message: Record<string, unknown>) => {
      if (message.type !== "spook/xray/focus") {
        return faked(message);
      }
      const answer = structuredClone(FOCUS);
      answer.device!.twin_of = "lamp";
      return answer;
    }) as typeof faked);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/motion?view=picture&lens=who_uses",
    );
    await flushPromises();

    const neighbours = wrapper
      .findAll(".xray-impact-neighbour")
      .map((each) => each.text());
    expect(neighbours).toEqual(["Switch"]);
  });

  it("brings the keyboard to the page again after a switch of lens", async () => {
    const { hass } = home();
    const { wrapper, router } = await mountPanel(hass, PAGE);

    (document.activeElement as HTMLElement | null)?.blur();
    await router.push("/xray/device/motion?view=list");
    await flushPromises();
    expect(document.activeElement?.hasAttribute("data-xray-landing")).toBe(
      true,
    );

    (document.activeElement as HTMLElement | null)?.blur();
    await router.push(PAGE);
    await flushPromises();
    expect(wrapper.find("[data-xray-impact] [data-xray-landing]").element).toBe(
      document.activeElement,
    );
  });

  it("says found nowhere on its own, with no way to remove anything", async () => {
    const { hass, state } = home();
    for (const kind of Object.keys(
      state.xrayImpact.uses,
    ) as (keyof typeof state.xrayImpact.uses)[]) {
      state.xrayImpact.uses[kind] = [];
    }
    const { wrapper } = await mountPanel(hass, PAGE);

    const say = wrapper.find("[data-xray-impact-say]");
    expect(say.text()).toContain("xray.uses.side.nowhere_short");
    expect(say.findAll("a, button")).toHaveLength(0);
    expect(wrapper.findAll("[data-xray-impact-group]")).toHaveLength(0);
    // The way home and the device's page stay where they always are.
    expect(wrapper.find("[data-xray-impact-way-home]").exists()).toBe(true);
  });

  it("keeps the lens and the view on the way up to its room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const room = wrapper
      .findAll("nav a")
      .find((link) => link.attributes("href")?.includes("/xray/area/landing"));
    expect(room!.attributes("href")).toContain("view=list");
    expect(room!.attributes("href")).toContain("lens=who_uses");
  });

  it("goes its way home under Rooms, the view kept", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const href = wrapper
      .find("[data-xray-impact-way-home]")
      .attributes("href")!;
    expect(href).toContain("/xray/device/motion");
    expect(href).toContain("view=list");
    expect(href).not.toContain("lens=");
  });

  it("says when what uses it could not be read, and tries again", async () => {
    const { hass, state, callWS } = home();
    state.refuseXrayImpact = { code: "unknown_error", message: "Boom" };
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-impact-list]").exists()).toBe(false);

    state.refuseXrayImpact = undefined;
    const retry = wrapper
      .findAll("button")
      .find((button) => button.text().includes("try_again"));
    await retry!.trigger("click");
    await flushPromises();

    expect(asks(callWS, "spook/xray/impact")).toBe(2);
    expect(wrapper.find("[data-xray-impact-list]").exists()).toBe(true);
  });
});

describe("a twin under the What uses it lens", () => {
  const pathOf = (name: string) =>
    /d="([^"]+)"/.exec(icons.icons[name]!.body)![1];

  it("draws the device and a neighbour as what their twins say they are", async () => {
    // Neither says what it is; their twins do: a motion sensor, a meter.
    const fake = home();
    fake.state.xray = xrayOverview({
      ...fake.state.xray,
      devices: [
        overviewDevice("motion", { name: "Stair motion" }),
        overviewDevice("lamp"),
        overviewDevice("switch"),
        overviewDevice("motion_mqtt", {
          twin_of: "motion",
          domain: "binary_sensor",
          device_class: "motion",
        }),
        overviewDevice("lamp_plug", {
          twin_of: "lamp",
          domain: "sensor",
          device_class: "power",
        }),
      ],
    });
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
      message.type === "spook/xray/focus"
        ? {
            ...structuredClone(FOCUS),
            device: { ...structuredClone(FOCUS.device!), domain: null },
          }
        : faked(message)) as typeof faked);

    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/device/motion?view=picture&lens=who_uses",
    );
    await vi.dynamicImportSettled();

    expect(
      wrapper.find("[data-xray-impact-device] svg path").attributes("d"),
    ).toBe(pathOf("motion-sensor"));
    const lamp = wrapper
      .findAll(".xray-impact-neighbour")
      .find((neighbour) => neighbour.text() === "Lamp")!;
    expect(lamp.find("svg path").attributes("d")).toBe(
      pathOf("meter-electric-outline"),
    );
  });
});
