/** One automation or script under the What uses it lens: what it reaches. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayReach } from "@spook/shared/websocket/xray-reach";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";
import {
  expectCompactLegend,
  expectKeysFromTheFrame,
  expectPanEndsOverTheFrame,
} from "./xray-frame-checks";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  // `phoneWith` spies on the getters of every element: never into the next test.
  vi.restoreAllMocks();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
});
enableAutoUnmount(afterEach);

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: "Zigbee",
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  ...overrides,
});

const answer = (overrides: Partial<XrayReach["place"]> = {}): XrayReach => ({
  place: {
    kind: "automation",
    id: "automation.goodnight",
    name: "Goodnight",
    edit_url: "/config/automation/edit/1700",
    off: null,
    blueprint: null,
    unsure: [],
    ...overrides,
  },
  entities: [],
  devices: {
    remote: { how: ["device"], roles: ["starts"], hubs: ["stick"] },
    door: { how: ["entity"], roles: ["checks"], hubs: ["bridge"] },
    lamp: { how: ["area:bedroom"], roles: ["does"], hubs: ["stick"] },
  },
  ways: [{ kind: "area", id: "bedroom", roles: ["does"] }],
  calls: [
    { id: "script.lights_off", name: "Lights off", known: true },
    { id: "script.gone", name: null, known: false },
  ],
  gone_named: [{ kind: "entity", id: "script.gone", roles: ["does"] }],
  hubs: { stick: 2, bridge: 1 },
  not_read: {
    unsure: [],
    disabled: {},
    dashboards_not_loaded: [],
    dashboards_drawn_by_home_assistant: [],
    devices_read_in: [],
    yaml_template_entities_read_for: [],
  },
});

/**
 * A home with a bedroom and a hall, and Goodnight: started by a remote,
 * checking the door, changing the lamp, on two hubs.
 */
const home = (
  reach: XrayReach | "not_found" = answer(),
  scriptKey: string | null = null,
) => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    areas: [
      {
        id: "bedroom",
        name: "Bedroom",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["remote", "lamp", "clock"],
      },
      {
        id: "hall",
        name: "Hall",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["door"],
      },
      {
        id: "attic",
        name: "Attic",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
    ],
    devices: [
      device("stick", { name: "Zigbee stick", kind: "hub" }),
      device("bridge", { name: "Hue Bridge", kind: "hub" }),
      device("remote", { hub: "stick" }),
      device("lamp", { hub: "stick" }),
      device("clock"),
      device("door", { hub: "bridge" }),
    ],
  });
  fake.hass.states["automation.goodnight"] = {
    entity_id: "automation.goodnight",
    state: "on",
    attributes: {
      friendly_name: "Goodnight",
      id: "1700",
      last_triggered: "2026-12-05T23:12:00+00:00",
    },
    last_changed: "2026-12-05T23:12:00+00:00",
    last_updated: "2026-12-05T23:12:00+00:00",
  };

  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) => {
    if (message.type === "spook/xray/reach") {
      if (reach === "not_found") {
        throw { code: "not_found", message: "There is no such place." };
      }
      return structuredClone(reach);
    }
    if (message.type === "config/entity_registry/get") {
      return { unique_id: scriptKey };
    }
    return faked(message);
  }) as typeof faked);
  return fake;
};

const PAGE = "/xray/place/automation.goodnight?view=list&lens=who_uses";
const PICTURE = "/xray/place/automation.goodnight?view=picture&lens=who_uses";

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

describe("one automation or script under the What uses it lens", () => {
  it("says what starts it, what it checks and how much it changes, by name", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const strip = wrapper.find("[data-xray-place-strip]");
    expect(strip.find("[data-xray-place-part=when]").text()).toContain(
      "Remote",
    );
    expect(strip.find("[data-xray-place-part=and_if]").text()).toContain(
      "Door",
    );
    expect(strip.find("[data-xray-place-part=then]").text()).toContain(
      'xray.uses.place.things {"count":1}',
    );
    // Its head: the same counts, never inside a sentence.
    expect(wrapper.find("[data-xray-place-reaches]").text()).toContain(
      'xray.uses.place.devices {"count":3}',
    );
  });

  it("says when it last ran, and opens that run in Home Assistant", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-place-ran]").text()).toContain(
      "xray.uses.place.ran",
    );
    expect(wrapper.find("[data-xray-place-last-run]").attributes("href")).toBe(
      "/config/automation/trace/1700",
    );
    expect(wrapper.find("[data-xray-place-open]").attributes("href")).toBe(
      "/config/automation/edit/1700",
    );
  });

  it("offers no last run for an automation without an id", async () => {
    const { hass } = home();
    delete hass.states["automation.goodnight"]!.attributes.id;
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-place-last-run]").exists()).toBe(false);
  });

  it("opens a script's last run by its key from the registry", async () => {
    const script = answer({
      kind: "script",
      id: "script.night",
      name: "Night",
    });
    const { hass } = home(script, "night_key");
    hass.states["script.night"] = {
      ...hass.states["automation.goodnight"]!,
      entity_id: "script.night",
      attributes: { last_triggered: "2026-12-05T23:12:00+00:00" },
    };
    const { wrapper } = await mountPanel(
      hass,
      "/xray/place/script.night?view=list",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-place-last-run]").attributes("href")).toBe(
      "/config/script/trace/night_key",
    );
  });

  it("lists every room it comes to, and opens a device under What uses it", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const bedroom = wrapper.find("[data-xray-place-list-room=bedroom]");
    expect(bedroom.text()).toContain(
      'xray.uses.place.share {"count":2,"of":3}',
    );
    expect(bedroom.text()).toContain("xray.uses.place.stepped");
    const remote = bedroom.find("[data-xray-place-device=remote]");
    expect(remote.attributes("href")).toContain("/xray/device/remote");
    expect(remote.attributes("href")).toContain("lens=who_uses");
    expect(remote.attributes("href")).toContain("view=list");
    // A room it does not come to is not in the list.
    expect(wrapper.find("[data-xray-place-list-room=attic]").exists()).toBe(
      false,
    );
  });

  it("says what it does with each device in its own words, never the device page's", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    // "It" is the automation here: the lamp does not act on it.
    const lamp = wrapper.find("[data-xray-place-device=lamp]");
    expect(lamp.text()).toContain("xray.uses.place.row_roles.does");
    expect(lamp.text()).not.toContain("xray.uses.device.groups");

    const picture = await mountPanel(hass, PICTURE);
    await flushPromises();
    const chip = picture.wrapper.find("[data-xray-place-thing=lamp]");
    expect(chip.attributes("aria-label")).toContain(
      "xray.uses.place.row_roles.does",
    );
    expect(chip.attributes("title")).not.toContain("xray.uses.device.roles");
    const legend = picture.wrapper.find(
      "[data-xray-place-frame] ul[aria-label]",
    );
    expect(legend.text()).toContain("xray.uses.place.legend_roles.does");
    expect(legend.text()).not.toContain("xray.uses.device.groups");
  });

  it("passes the keyboard and a pan let go of over the frame on to the picture", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    await expectKeysFromTheFrame(wrapper, "[data-xray-place-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-place-frame]");
  });

  it("wraps its frame on a phone, instead of a row to scroll sideways", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    // Scrolled sideways, the last hub was cut at the edge of the screen.
    const frame = wrapper.find("[data-xray-place-frame]");
    expect(frame.classes()).not.toContain("overflow-x-auto");
    const leans = frame.find("[data-xray-place-leans]");
    for (const wraps of [leans.element.parentElement!, leans.element]) {
      expect(wraps.classList).toContain("flex-wrap");
      expect(wraps.classList).toContain("min-w-0");
      expect(wraps.classList).not.toContain("shrink-0");
    }
    expect(frame.find("ul").classes()).toContain("flex-wrap");
    // And as small as the other legends, so the picture keeps its room.
    expectCompactLegend(frame.find("ul"), "13px");
    expect(frame.findAll("ul [data-xray-legend-text]")).toHaveLength(1);
  });

  it("lays its frame out in rows on a phone, More and the zoom along the bottom", async () => {
    // A phone's pane: the rooms do not fit across, More to the right shows.
    // More below is the same button, with the same classes.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(358);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();
    vi.restoreAllMocks();

    // Beside a column of its own, the zoom gave every part a row: the
    // frame took the picture's room. On a phone the frame wraps the parts
    // itself: the hubs, then More, the legend where it fits, and the zoom.
    const frame = wrapper.find("[data-xray-place-frame]");
    expect(frame.classes()).toEqual(
      expect.arrayContaining(["max-sm:flex-wrap", "max-sm:gap-y-1"]),
    );
    const leans = frame.find("[data-xray-place-leans]");
    expect(leans.element.parentElement!.classList).toContain("max-sm:contents");
    const orderOf = (element: Element) =>
      [...element.classList].find((name) => name.startsWith("max-sm:order-"));
    const more = frame.findAll(
      "[data-xray-picture-more-below], [data-xray-picture-more-right]",
    );
    expect(more.length).toBeGreaterThan(0);
    for (const button of more) {
      expect(orderOf(button.element)).toBe("max-sm:order-3");
    }
    expect(orderOf(leans.element)).toBe("max-sm:order-1");
    expect(leans.classes()).toContain("max-sm:basis-full");
    // Never squeezed to nothing beside the buttons: see the legend on a
    // phone, below.
    expect(frame.find("ul").classes()).not.toContain("max-sm:flex-1");
    const zoom = frame.find("[data-xray-frame-zoom]");
    expect(orderOf(zoom.element)).toBe("max-sm:order-4");
    expect(zoom.classes()).toContain("max-sm:ml-auto");
    // In rows that narrow, a long hub name or legend item wraps its words,
    // instead of running into the zoom or past the edge of the screen.
    expect(leans.classes()).toContain("max-sm:whitespace-normal");
    expect(frame.find("ul").classes()).toContain("max-sm:whitespace-normal");
    // A name of one long word too: the chip keeps to the frame's width.
    expect(leans.find("a").classes()).toEqual(
      expect.arrayContaining(["max-sm:max-w-full", "max-sm:wrap-anywhere"]),
    );
  });

  it("goes by Tab in the order the eye reads, on a phone and from sm up", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(358);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();
    vi.restoreAllMocks();

    const frame = wrapper.find("[data-xray-place-frame]").element;
    // The order a flex row shows its parts in: by `order`, then as written.
    // On a phone the row between them is `contents`: its parts are the
    // frame's own.
    const shown = (prefix: string, parts: Element[]) =>
      parts
        .map((element, index) => {
          const order = [...element.classList].find((name) =>
            name.startsWith(`${prefix}order-`),
          );
          return {
            element,
            index,
            order: order ? Number(order.slice(`${prefix}order-`.length)) : 0,
          };
        })
        .sort(
          (one, other) => one.order - other.order || one.index - other.index,
        )
        .map(({ element }) => element);
    const part = (element: Element) =>
      element.closest(
        "[data-xray-place-leans], [data-xray-place-legend], [data-xray-frame-zoom], [data-xray-picture-more-below], [data-xray-picture-more-right]",
      )!;
    // What Tab reaches at a width: what is not hidden there. Hidden takes
    // a link out of the order of Tab.
    const reached = (hiddenClass: string) => [
      ...new Set(
        [...frame.querySelectorAll("a[href], button")]
          .filter((element) => !element.closest(`[class~="${hiddenClass}"]`))
          .map(part),
      ),
    ];
    const named = (element: Element) =>
      [
        "data-xray-picture-more-below",
        "data-xray-picture-more-right",
        "data-xray-place-leans",
        "data-xray-frame-zoom",
      ].find((name) => element.hasAttribute(name));

    // On a phone: the hubs, More, the zoom, as written and as shown.
    const phone = reached("max-sm:hidden");
    expect(phone.length).toBeGreaterThan(2);
    expect(phone).toEqual(shown("max-sm:", phone));
    expect(phone.map(named)[0]).toBe("data-xray-place-leans");

    // From sm up as before: More, the hubs, the zoom, as written and as
    // shown.
    const wide = reached("sm:hidden");
    expect(wide).toEqual(shown("sm:", wide));
    expect(wide.map(named)).toEqual([
      ...(frame.querySelector("[data-xray-picture-more-below]")
        ? ["data-xray-picture-more-below"]
        : []),
      ...(frame.querySelector("[data-xray-picture-more-right]")
        ? ["data-xray-picture-more-right"]
        : []),
      "data-xray-place-leans",
      "data-xray-frame-zoom",
    ]);
  });

  describe("the legend on a phone", () => {
    /**
     * A phone 390 wide, its pane 844 tall. Each part of the frame as wide
     * as it is on one line: the legend `legend`, each More `more`, the zoom
     * 104. The frame itself `frame` tall.
     */
    const phoneWith = (legend: number, more: number, frame = 60) => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        390,
      );
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
        844,
      );
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
        function (this: HTMLElement) {
          if (this.matches("[data-xray-place-legend]")) {
            return legend;
          }
          if (
            this.matches(
              "[data-xray-picture-more-below], [data-xray-picture-more-right]",
            )
          ) {
            return more;
          }
          return this.matches("[data-xray-frame-zoom]") ? 104 : 0;
        },
      );
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.matches("[data-xray-place-frame]") ? frame : 0;
        },
      );
    };
    const orderOf = (element: Element) =>
      Number(
        [...element.classList]
          .find((name) => name.startsWith("max-sm:order-"))
          ?.slice("max-sm:order-".length),
      );

    it("gives the legend a line of its own above the buttons when it does not fit beside them", async () => {
      phoneWith(420, 130, 190);
      const { hass } = home();
      const { wrapper } = await mountPanel(hass, PICTURE);
      await flushPromises();

      const frame = wrapper.find("[data-xray-place-frame]");
      const legend = frame.find("[data-xray-place-legend]");
      // Across the frame, its words wrapped, never squeezed beside them.
      expect(legend.classes()).toContain("max-sm:basis-full");
      expect(legend.classes()).not.toContain("max-sm:flex-1");
      expect(legend.classes()).toContain("max-sm:whitespace-normal");
      const buttons = frame.findAll(
        "[data-xray-picture-more-below], [data-xray-picture-more-right], [data-xray-frame-zoom]",
      );
      expect(buttons.length).toBeGreaterThan(1);
      for (const button of buttons) {
        expect(orderOf(legend.element)).toBeLessThan(orderOf(button.element));
      }
      // The frame is taller for it, and the picture ends above it: the
      // legend lies on no room at rest.
      const cut = wrapper.find("[data-xray-cut]").element as HTMLElement;
      expect(Number.parseFloat(cut.style.height)).toBeLessThanOrEqual(
        844 - 190,
      );
    });

    it("lets the legend share the bottom row with the buttons when all of it fits", async () => {
      phoneWith(110, 50);
      const { hass } = home();
      const { wrapper } = await mountPanel(hass, PICTURE);
      await flushPromises();

      const frame = wrapper.find("[data-xray-place-frame]");
      const legend = frame.find("[data-xray-place-legend]");
      expect(legend.classes()).not.toContain("max-sm:basis-full");
      const more = frame.findAll(
        "[data-xray-picture-more-below], [data-xray-picture-more-right]",
      );
      expect(more.length).toBeGreaterThan(0);
      for (const button of more) {
        expect(orderOf(legend.element)).toBe(orderOf(button.element));
      }
      expect(orderOf(legend.element)).toBeLessThan(
        orderOf(frame.find("[data-xray-frame-zoom]").element),
      );
    });
  });

  it("names each hub, and opens its own page under What uses it", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const hubs = wrapper.find("[data-xray-place-hubs]");
    expect(hubs.text()).toContain("xray.uses.place.hubs_title");
    const stick = hubs.find("[data-xray-place-hub=stick]");
    expect(stick.text()).toContain("Zigbee stick");
    // In this page's own role labels: nothing about "they".
    expect(stick.text()).toContain('xray.uses.place.role.starts {"names":"1"}');
    expect(stick.text()).toContain('xray.uses.place.role.does {"names":"1"}');
    expect(stick.text()).toContain('xray.uses.place.devices {"count":2}');
    expect(stick.text()).not.toContain("xray.uses.hub.");
    expect(stick.attributes("href")).toContain("/xray/device/stick");
    expect(stick.attributes("href")).toContain("lens=who_uses");
    expect(hubs.find("[data-xray-place-hub=bridge]").exists()).toBe(true);
  });

  it("opens a script it calls on its own page, and says one that is gone", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper
        .find("[data-xray-place-call='script.lights_off']")
        .attributes("href"),
    ).toContain("/xray/place/script.lights_off");
    const gone = wrapper.find("[data-xray-place-call-gone='script.gone']");
    expect(gone.text()).toContain("xray.uses.place.call_gone");
    expect(gone.findAll("a, button")).toHaveLength(0);
  });

  it("says it is switched off, and what it names", async () => {
    const { hass } = home(answer({ off: "switched_off" }));
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-place-lead]").text()).toContain(
      "xray.uses.place.lead.switched_off",
    );
  });

  it("says what it is not sure of, and the known limit in how it reads", async () => {
    const { hass } = home(answer({ unsure: ["calls_worked_out"] }));
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-place-unsure]").text()).toContain(
      "xray.uses.place.unsure.calls_worked_out",
    );
    expect(wrapper.find("[data-xray-place-how]").text()).toContain(
      "xray.uses.place.how",
    );
  });

  it("says one sentence for a place that is not there, with the way back only", async () => {
    const { hass } = home("not_found");
    const { wrapper } = await mountPanel(hass, PAGE);

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.text()).toContain("xray.uses.place.not_found");
    expect(missing.findAll("a, button")).toHaveLength(1);
    expect(wrapper.find("[data-xray-place-open]").exists()).toBe(false);
  });

  it("offers nothing to change, delete or clean up", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.text()).not.toMatch(/remove|delete|clean|disable|would/i);
  });

  it("draws the house, lit where it comes, faded where it does not", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    const bedroom = wrapper.find("[data-xray-place-room=bedroom]");
    expect(bedroom.attributes("data-faded")).toBeUndefined();
    expect(bedroom.find("[data-xray-place-share]").text()).toContain(
      '"count":2,"of":3',
    );
    // A screen reader hears the share too: the header is for the eye.
    expect(bedroom.attributes("aria-label")).toContain('"count":2,"of":3');
    // Marks per role: the remote starts it.
    expect(
      bedroom
        .find("[data-xray-place-thing=remote] [data-role=starts]")
        .exists(),
    ).toBe(true);
    expect(
      wrapper.find("[data-xray-place-room=attic]").attributes("data-faded"),
    ).toBe("");
    // What it leans on, in the frame under the picture, never on it.
    const leans = wrapper.find(
      "[data-xray-place-frame] [data-xray-place-leans]",
    );
    expect(leans.text()).toContain("Zigbee stick");
    expect(
      wrapper.find("[data-xray-world] [data-xray-place-leans]").exists(),
    ).toBe(false);
  });

  it("keeps a drag or a wheel on the lenses and views off the picture", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    expect(leakingOut(wrapper.find("[data-xray-bar]").element)).toEqual([]);
  });

  it("offers only the lens with a page for one automation or script", async () => {
    const { hass } = home();
    for (const address of [PAGE, PICTURE]) {
      const { wrapper } = await mountPanel(hass, address);
      await flushPromises();

      expect(
        wrapper
          .findAll("[data-xray-lens]")
          .map((lens) => lens.attributes("data-xray-lens")),
      ).toEqual(["who_uses"]);
      wrapper.unmount();
    }
  });

  it("says where you are once on the picture, whole: the copy that measures it is never read", async () => {
    const { hass } = home(
      answer({ name: "Goodnight, every light in the house off" }),
    );
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    const crumbs = wrapper.findAll("[data-xray-crumb]");
    const read = crumbs.filter(
      (crumb) => !crumb.element.closest("[aria-hidden=true][inert]"),
    );
    expect(read).toHaveLength(1);
    expect(read[0]?.find("[aria-current=page]").text()).toBe(
      "Goodnight, every light in the house off",
    );
    expect(read[0]?.html()).not.toContain("truncate");
    // Its cell is no wider than the bar: one long word breaks, never sticks out.
    expect(read[0]?.element.parentElement?.classList).toContain("max-w-full");
  });

  it("draws No room yet as a room of its own: its share, no way to another task", async () => {
    const fake = home();
    fake.state.xray!.no_room = ["spare"];
    fake.state.xray!.devices.push(device("spare"));
    const { wrapper } = await mountPanel(fake.hass, PICTURE);
    await flushPromises();

    const corner = wrapper.find("[data-xray-corner]");
    expect(corner.element.tagName).toBe("SECTION");
    expect(corner.attributes("href")).toBeUndefined();
    expect(corner.find("[data-xray-corner-share]").text()).toContain(
      'xray.uses.place.share {"count":0,"of":1}',
    );
    // A screen reader hears its share, not how many the home has there.
    expect(corner.attributes("aria-label")).toContain(
      'xray.uses.place.share {"count":0,"of":1}',
    );
    // It touches none of them: faded, like a room it does not come to.
    expect(corner.attributes("data-faded")).toBe("");
    expect(corner.text()).not.toContain("xray.corner.give");
  });

  it("keeps what starts it, checks and changes in the side, below md where the strip on the picture would lie under the lens switch", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    const strip = wrapper.find("[data-xray-place-side-strip]");
    expect(strip.exists()).toBe(true);
    expect(strip.text()).toContain("Remote");
    // Exactly one of the two shows at any width: md is where the lens
    // switch moves from under the crumb to the middle of the bar.
    expect(strip.classes()).toContain("md:hidden");
    expect(
      wrapper.find("[data-xray-place-over] [data-xray-place-strip]").classes(),
    ).toContain("max-md:hidden");
  });

  it("names what it changes outside the house in the side of the picture, in the list's words", async () => {
    const reach = answer();
    reach.entities = [
      {
        entity_id: "input_boolean.guests",
        device: null,
        area: null,
        known: true,
        icon: null,
        roles: ["does"],
      },
    ];
    const fake = home(reach);
    fake.hass.states["input_boolean.guests"] = {
      entity_id: "input_boolean.guests",
      state: "off",
      attributes: { friendly_name: "Guests" },
      last_changed: "2026-12-05T23:12:00+00:00",
      last_updated: "2026-12-05T23:12:00+00:00",
    };
    const { wrapper } = await mountPanel(fake.hass, PICTURE);
    await flushPromises();

    const outside = wrapper.find("[data-xray-place-side-outside]");
    expect(outside.exists()).toBe(true);
    expect(outside.text()).toContain("xray.uses.place.outside_title");
    const helper = outside.find(
      '[data-xray-place-entity="input_boolean.guests"]',
    );
    expect(helper.text()).toContain("Guests");
    expect(helper.text()).toContain("xray.uses.place.row_roles.does");
    wrapper.unmount();

    // The list names it itself: not twice on one screen.
    const list = await mountPanel(fake.hass, PAGE);
    await flushPromises();
    expect(list.wrapper.find("[data-xray-place-outside]").exists()).toBe(true);
    expect(list.wrapper.find("[data-xray-place-side-outside]").exists()).toBe(
      false,
    );
  });
});

describe("an entity without a device on the page", () => {
  it("draws the icon somebody gave it, in the list and in the side", async () => {
    homeAssistantIcons();
    const reach = answer();
    reach.entities = [
      {
        entity_id: "input_boolean.guests",
        device: null,
        area: null,
        known: true,
        icon: "spook:ghost",
        roles: ["does"],
      },
    ];
    const fake = home(reach);

    for (const [view, row] of [
      [PAGE, "[data-xray-place-outside]"],
      [PICTURE, "[data-xray-place-side-outside]"],
    ] as const) {
      const { wrapper } = await mountPanel(fake.hass, view);
      await flushPromises();

      const guests = wrapper.find(
        `${row} [data-xray-place-entity="input_boolean.guests"]`,
      );
      expect(guests.find("svg[data-icon-drawing] path").attributes("d")).toBe(
        "S-ghost",
      );
      wrapper.unmount();
    }
  });
});

describe("one automation or script opened from a repair", () => {
  const KEY = "spook.automation_unknown_entity_references_automation.goodnight";

  /** Goodnight starts on a light that is gone, and Spook said so. */
  const withGone = ({
    onlyGone = false,
    alsoGone = [] as XrayReach["gone_named"],
    // The light has a state again, before the repair looked again.
    back = false,
  } = {}) => {
    const reach = answer();
    if (onlyGone) {
      reach.devices = {};
      reach.ways = [];
      reach.calls = [];
      reach.hubs = {};
    }
    reach.entities = [
      {
        entity_id: "light.gone",
        device: null,
        area: null,
        known: false,
        icon: null,
        roles: ["starts"],
      },
    ];
    reach.gone_named = [
      { kind: "entity", id: "light.gone", roles: ["starts"] },
      // Gone too, but not what the repair says: not counted for it.
      { kind: "area", id: "shed", roles: ["does"] },
      ...alsoGone,
    ];
    if (back) {
      reach.entities[0]!.known = true;
      reach.gone_named = reach.gone_named.filter(
        (row) => row.id !== "light.gone",
      );
    }
    const fake = home(reach);
    fake.state.xrayProblems = problemsAnswer({
      repairs: {
        [KEY]: {
          domain: "spook",
          issue_id: KEY.slice("spook.".length),
          spook: true,
          issue_domain: "automation",
          severity: "warning",
          translation_key: null,
          placeholders: {},
          created: "2026-12-07T07:00:00Z",
          placed_by: null,
          owner: { kind: "entity", id: "automation.goodnight" },
          names: [],
          gone: ["light.gone"],
          gone_kinds: { "light.gone": "entity" },
          devices: [],
          areas: [],
          floors: [],
          link: "/config/repairs",
        },
      },
    });
    return fake;
  };

  it("says when it could not read the repair it came from, keeps the place, and tries again", async () => {
    for (const address of [PAGE, PICTURE]) {
      const fake = withGone();
      fake.state.refuseXrayProblems = {
        code: "unknown_error",
        message: "Nope",
      };
      const { wrapper } = await mountPanel(
        fake.hass,
        `${address}&repair=${KEY}`,
      );
      await flushPromises();

      const failed = wrapper.findAll("[data-xray-from-repair-problem]");
      expect(failed).toHaveLength(1);
      expect(failed[0]!.text()).toContain("xray.from_repair.failed");
      expect(wrapper.find("[data-xray-place]").exists()).toBe(true);

      fake.state.refuseXrayProblems = undefined;
      await failed[0]!.find("[data-xray-retry]").trigger("click");
      await flushPromises();

      expect(wrapper.find("[data-xray-from-repair-problem]").exists()).toBe(
        false,
      );
      expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
      wrapper.unmount();
    }
  });

  it("keeps the bar above the page when the page's own read fails", async () => {
    const fake = withGone();
    fake.state.refuseXray = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(fake.hass, `${PAGE}&repair=${KEY}`);
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${KEY}`);
  });

  it("keeps the repair and the way back to it when the automation is not there", async () => {
    const fake = home("not_found");
    fake.state.xrayProblems = withGone().state.xrayProblems;
    const { wrapper } = await mountPanel(fake.hass, `${PAGE}&repair=${KEY}`);
    await flushPromises();

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.exists()).toBe(true);
    expect(
      missing.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${KEY}`);
  });

  it("says a failed repair read when the automation is not there, and tries again", async () => {
    const fake = home("not_found");
    fake.state.xrayProblems = withGone().state.xrayProblems;
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(fake.hass, `${PAGE}&repair=${KEY}`);
    await flushPromises();

    const failed = wrapper.find(
      "[data-xray-missing] [data-xray-from-repair-problem]",
    );
    expect(failed.exists()).toBe(true);

    fake.state.refuseXrayProblems = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(
      wrapper.find("[data-xray-missing] [data-xray-from-repair]").exists(),
    ).toBe(true);
  });

  it("says what is gone once: in What is gone, not again under Not in the house", async () => {
    const { hass } = withGone();
    const { wrapper } = await mountPanel(hass, `${PAGE}&repair=${KEY}`);
    await flushPromises();

    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    expect(
      wrapper.find('[data-xray-from-repair-gone="light.gone"]').exists(),
    ).toBe(true);
    expect(wrapper.find('[data-xray-place-entity="light.gone"]').exists()).toBe(
      false,
    );
  });

  it("marks the part of the strip that names it in a word, and the legend says so", async () => {
    const { hass } = withGone();
    const { wrapper } = await mountPanel(hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const when = wrapper.find('[data-xray-place-part="when"]');
    expect(when.find("[data-xray-place-part-gone]").text()).toContain(
      'xray.from_repair.strip_gone {"count":1}',
    );
    expect(wrapper.text()).toContain("xray.from_repair.legend_gone");
  });

  it("says the repair it came from when the address gains it, on the page already open", async () => {
    const fake = withGone();
    const { wrapper, router } = await mountPanel(fake.hass, PICTURE);
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);
    // No repair to come from: Problems is not asked.
    expect(
      fake.callWS.mock.calls.some(
        ([message]) => message.type === "spook/xray/problems",
      ),
    ).toBe(false);

    await router.push(`${PICTURE}&repair=${KEY}`);
    await flushPromises();
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-place-part-gone]").exists()).toBe(true);

    await router.back();
    await flushPromises();
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);
  });

  it("counts a gone device, area, floor or label in its part of the strip too", async () => {
    const gone = "0123456789abcdef0123456789abcdef";
    const fake = withGone({
      alsoGone: [
        { kind: "device", id: gone, roles: ["does"] },
        { kind: "floor", id: "loft", roles: ["checks", "does"] },
      ],
    });
    const repair = fake.state.xrayProblems.repairs[KEY]!;
    repair.gone = [gone, "light.gone", "loft"];
    repair.gone_kinds = {
      [gone]: "device",
      "light.gone": "entity",
      loft: "floor",
    };
    const { wrapper } = await mountPanel(fake.hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const count = (part: string) =>
      wrapper
        .find(`[data-xray-place-part="${part}"] [data-xray-place-part-gone]`)
        .attributes("data-xray-place-part-gone");
    expect(count("when")).toBe("1");
    expect(count("and_if")).toBe("1");
    // The device and the floor; not the shed, which the repair does not say.
    expect(count("then")).toBe("2");
  });

  it("counts a gone area only as the area, not the label of the same ID", async () => {
    const fake = withGone({
      alsoGone: [{ kind: "label", id: "shed", roles: ["checks"] }],
    });
    const repair = fake.state.xrayProblems.repairs[KEY]!;
    repair.gone = ["light.gone", "shed"];
    repair.gone_kinds = { "light.gone": "entity", shed: "area" };
    const { wrapper } = await mountPanel(fake.hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const part = (name: string) =>
      wrapper.find(
        `[data-xray-place-part="${name}"] [data-xray-place-part-gone]`,
      );
    expect(part("then").attributes("data-xray-place-part-gone")).toBe("1");
    expect(part("and_if").exists()).toBe(false);
  });

  it("counts only an entity for what the repair says no kind of", async () => {
    const fake = withGone();
    const repair = fake.state.xrayProblems.repairs[KEY]!;
    // A gone trigger ID `shed`: no thing, but an area of that ID is gone too.
    repair.gone = ["light.gone", "shed"];
    repair.gone_kinds = { "light.gone": null, shed: null };
    const { wrapper } = await mountPanel(fake.hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const part = (name: string) =>
      wrapper.find(
        `[data-xray-place-part="${name}"] [data-xray-place-part-gone]`,
      );
    expect(part("when").attributes("data-xray-place-part-gone")).toBe("1");
    expect(part("then").exists()).toBe(false);
  });

  it("counts what is gone by its ID, not by the name it shows", async () => {
    const fake = withGone();
    // Home Assistant still holds a state for it, with a name of its own.
    fake.hass.states["light.gone"] = {
      ...fake.hass.states["automation.goodnight"]!,
      entity_id: "light.gone",
      attributes: { friendly_name: "Old hall light" },
    };
    const { wrapper } = await mountPanel(fake.hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const when = wrapper.find('[data-xray-place-part="when"]');
    expect(when.find("[data-xray-place-part-gone]").exists()).toBe(true);
  });

  it("counts what the repair lists that has a state again, once", async () => {
    const { hass } = withGone({ back: true });
    const { wrapper } = await mountPanel(hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const when = wrapper.find(
      '[data-xray-place-part="when"] [data-xray-place-part-gone]',
    );
    expect(when.attributes("data-xray-place-part-gone")).toBe("1");
  });

  it("counts a gone entity in every role it has, watched and called", async () => {
    const fake = withGone({
      // The light is called too: only the gone row says so.
      alsoGone: [
        { kind: "entity", id: "light.gone", roles: ["starts", "does"] },
      ],
    });
    const { wrapper } = await mountPanel(fake.hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const count = (part: string) =>
      wrapper
        .find(`[data-xray-place-part="${part}"] [data-xray-place-part-gone]`)
        .attributes("data-xray-place-part-gone");
    expect(count("when")).toBe("1");
    expect(count("then")).toBe("1");
  });

  it("keeps a part that names only what is gone, to say so", async () => {
    const fake = withGone({ onlyGone: true });
    const repair = fake.state.xrayProblems.repairs[KEY]!;
    repair.gone = ["light.gone", "shed"];
    repair.gone_kinds = { "light.gone": "entity", shed: "area" };
    const { wrapper } = await mountPanel(fake.hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const then = wrapper.find('[data-xray-place-part="then"]');
    expect(then.exists()).toBe(true);
    expect(
      then
        .find("[data-xray-place-part-gone]")
        .attributes("data-xray-place-part-gone"),
    ).toBe("1");
  });

  it("keeps a drag or a wheel on the repair bar off the picture", async () => {
    const { hass } = withGone();
    const { wrapper } = await mountPanel(hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    const bars = wrapper.findAll("[data-xray-from-repair]");
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) {
      const leaked: string[] = [];
      for (const kind of PANS) {
        bar.element.parentElement!.addEventListener(kind, () =>
          leaked.push(kind),
        );
        bar.element.dispatchEvent(new Event(kind, { bubbles: true }));
      }
      expect(leaked).toEqual([]);
    }
  });

  it("says what is gone once in the picture's side too", async () => {
    const { hass } = withGone();
    const { wrapper } = await mountPanel(hass, `${PICTURE}&repair=${KEY}`);
    await flushPromises();

    expect(
      wrapper.find('[data-xray-from-repair-gone="light.gone"]').exists(),
    ).toBe(true);
    expect(wrapper.find('[data-xray-place-entity="light.gone"]').exists()).toBe(
      false,
    );
  });

  it("never says it touches nothing when all it names is gone", async () => {
    // Goodnight names only the light that is gone.
    const { hass } = withGone({ onlyGone: true });
    const { wrapper } = await mountPanel(hass, `${PAGE}&repair=${KEY}`);
    await flushPromises();

    expect(wrapper.find("[data-xray-place-nothing]").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("xray.uses.place.say.nothing");
  });

  it("stays as it was without a repair to come from", async () => {
    const { hass } = withGone();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-from-repair-side]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-place-part-gone]").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("xray.from_repair.legend_gone");
    wrapper.unmount();

    const list = await mountPanel(hass, PAGE);
    await flushPromises();
    expect(
      list.wrapper.find('[data-xray-place-entity="light.gone"]').exists(),
    ).toBe(true);
  });
});

describe("the picture of one automation or script, at rest", () => {
  /** The smallest font size the house is drawn with: the floors' rails. */
  const smallestInTheHouse = () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/assets/xray.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    return Math.min(
      ...[
        ...css.matchAll(/\.xray-rail[^{}]*\{[^{}]*?font-size:\s*([\d.]+)px/gu),
      ].map(([, size]) => Number(size)),
    );
  };

  it.each([
    ["a desktop", 1100, 900],
    ["a phone", 390, 844],
  ])("draws no text under 12 pixels on %s", async (_, width, height) => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      height,
    );
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PICTURE);
    await flushPromises();

    const world = (wrapper.find("[data-xray-world]").element as HTMLElement)
      .style.transform;
    const scale = Number(world.match(/scale\(([\d.]+)\)/u)![1]);
    expect(smallestInTheHouse()).toBe(12);
    expect(smallestInTheHouse() * scale).toBeGreaterThanOrEqual(12);
  });
});
