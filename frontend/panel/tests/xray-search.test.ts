/** X-ray's search: rooms and devices by name, from the field in its bar. */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readHome } from "../src/xray";
import { searchHome, SHOWN } from "../src/xray-search";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

// The browser scrolls a picked option into view. The test DOM cannot.
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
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

/**
 * Two floors: a hallway and a kitchen downstairs, an office upstairs, and a
 * garden on no floor. A plug in most of them, and one in no room yet.
 */
const plugs = (): XrayOverview =>
  xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["office"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["hallway", "kitchen"],
      },
    ],
    areas: [
      {
        id: "office",
        name: "Office",
        floor: "up",
        icon: "mdi:desk",
        outside: false,
        outside_from: null,
        devices: ["desk_plug"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["hallway_plug", "hallway_plug_matter"],
      },
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "down",
        icon: "mdi:stove",
        outside: false,
        outside_from: null,
        devices: ["coffee", "weather"],
      },
      {
        id: "garden",
        name: "Garden",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["pond"],
      },
    ],
    devices: [
      device("desk_plug", { name: "Desk plug", state: "unavailable" }),
      device("hallway_plug", {
        name: "Hallway plug",
        same_as: ["hallway_plug_matter"],
      }),
      device("hallway_plug_matter", {
        name: "Smart plug",
        integration: "matter",
        same_as: ["hallway_plug"],
        twin_of: "hallway_plug",
      }),
      device("coffee", { name: "Café machine plug", state: "disabled" }),
      device("weather", { name: "Forecast plug", kind: "service" }),
      device("pond", { name: "Pond pump plug" }),
      device("tree", { name: "Christmas tree plug" }),
    ],
    no_room: ["tree"],
  });

const names = (found: { name: { text: string }[] }[]) =>
  found.map((each) => each.name.map((part) => part.text).join(""));

describe("Searching the home", () => {
  const home = readHome(plugs());

  it("finds the things the picture draws, and nothing for nothing", () => {
    const found = searchHome(home, "plug");

    // The other half of a twin is its leader, a service is not drawn.
    expect(names(found.devices)).toEqual([
      "Café machine plug",
      "Christmas tree plug",
      "Desk plug",
      "Hallway plug",
      "Pond pump plug",
    ]);
    expect(searchHome(home, "   ")).toEqual({
      areas: [],
      devices: [],
      places: [],
      total: { areas: 0, devices: 0, places: 0 },
    });
  });

  it("finds automations and scripts by name, and asks for them only when typed", () => {
    const places = vi.fn(() => [
      {
        kind: "automation" as const,
        id: "automation.goodnight",
        name: "Goodnight",
      },
      {
        kind: "script" as const,
        id: "script.night_lights",
        name: "Night lights",
      },
      { kind: "automation" as const, id: "automation.wake", name: "Wake up" },
    ]);

    expect(searchHome(home, "", places).places).toEqual([]);
    expect(places).not.toHaveBeenCalled();

    const found = searchHome(home, "night", places);
    expect(found.places.map((each) => each.place.id)).toEqual([
      "script.night_lights",
      "automation.goodnight",
    ]);
    expect(found.places[0]!.path).toBe("/xray/place/script.night_lights");
    expect(found.total.places).toBe(2);
  });

  it("does not mind case or accents, either way", () => {
    expect(names(searchHome(home, "CAFE").devices)).toEqual([
      "Café machine plug",
    ]);
    expect(names(searchHome(home, "café").devices)).toEqual([
      "Café machine plug",
    ]);
  });

  it("finds a Greek name in capitals, its final sigma too", () => {
    const greek = readHome(
      xrayOverview({
        devices: [device("light", { name: "Φως" })],
        no_room: ["light"],
      }),
    );

    expect(names(searchHome(greek, "ΦΩΣ").devices)).toEqual(["Φως"]);
  });

  it("finds every word somewhere: in the name, the room or the floor", () => {
    expect(names(searchHome(home, "plug ground").devices)).toEqual([
      "Café machine plug",
      "Hallway plug",
    ]);
    expect(names(searchHome(home, "first").areas)).toEqual(["Office"]);
    expect(names(searchHome(home, "plug attic").devices)).toEqual([]);
  });

  it("puts the names that start with it first, then a word that does", () => {
    const found = searchHome(home, "p");

    expect(names(found.devices).slice(0, 2)).toEqual([
      "Pond pump plug",
      "Café machine plug",
    ]);
  });

  it("marks what was typed in the name, as the name is written", () => {
    const [cafe] = searchHome(home, "cafe plug").devices;

    expect(cafe!.name).toEqual([
      { text: "Café", hit: true },
      { text: " machine ", hit: false },
      { text: "plug", hit: true },
    ]);
  });

  it("says where a thing is, and what it is doing", () => {
    const found = searchHome(home, "plug").devices;
    const of = (name: string) =>
      found.find(
        (each) => each.name.map((part) => part.text).join("") === name,
      )!;

    expect(of("Desk plug")).toMatchObject({
      area: "Office",
      floor: "First floor",
      device: { mark: "unreachable" },
      path: "/xray/device/desk_plug",
    });
    expect(of("Pond pump plug")).toMatchObject({ area: "Garden", floor: null });
    expect(of("Christmas tree plug")).toMatchObject({ area: null });
    expect(of("Café machine plug").device.mark).toBe("off");
  });

  it("shows the first few, and counts them all", () => {
    const many = xrayOverview({
      devices: Array.from({ length: 12 }, (_, index) =>
        device(`lamp_${index}`, { name: `Lamp ${index}` }),
      ),
      no_room: Array.from({ length: 12 }, (_, index) => `lamp_${index}`),
    });
    const found = searchHome(readHome(many), "lamp");

    expect(found.devices).toHaveLength(SHOWN.devices);
    expect(found.total.devices).toBe(12);
  });
});

type Home = ReturnType<typeof homeAssistant>;
type Prepare = (home: Home) => void;

/** How often the home was asked for. */
const overviewAsks = (callWS: Home["callWS"]) =>
  callWS.mock.calls.filter(
    ([message]) => message.type === "spook/xray/overview",
  ).length;

/** The panel behind X-ray's own door, with the field in its bar. */
const openXray = async (path = "/xray", prepare?: Prepare) => {
  const home = homeAssistant();
  home.state.xray = plugs();
  prepare?.(home);
  const mounted = await mountPanel(home.hass, path, "xray");
  const field = mounted.wrapper.find<HTMLInputElement>(
    "[data-xray-bar] [data-xray-search-field]",
  );
  return { ...home, ...mounted, field };
};

const type = async (
  field: Awaited<ReturnType<typeof openXray>>["field"],
  text: string,
) => {
  await field.trigger("focus");
  await field.setValue(text);
  await flushPromises();
};

describe("The search field of X-ray", () => {
  it("sits in the bar, and asks for the home only once it is used", async () => {
    const { field, callWS } = await openXray("/xray/no-room");
    const asks = () =>
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/xray/overview",
      ).length;
    const before = asks();

    expect(field.attributes("role")).toBe("combobox");
    expect(field.attributes("aria-expanded")).toBe("false");

    await type(field, "desk");
    expect(asks()).toBe(before + 1);
  });

  it("lists rooms and devices, and walks them with the arrow keys", async () => {
    const { wrapper, field } = await openXray();
    await type(field, "hall");

    expect(field.attributes("aria-expanded")).toBe("true");
    const options = wrapper.findAll("[role=option]");
    expect(
      options.map((option) => option.attributes("data-xray-search-option")),
    ).toEqual(["hallway", "hallway_plug"]);
    expect(field.attributes("aria-activedescendant")).toBe(
      options[0]!.attributes("id"),
    );

    await field.trigger("keydown", { key: "ArrowDown" });
    expect(field.attributes("aria-activedescendant")).toBe(
      options[1]!.attributes("id"),
    );
    expect(options[1]!.attributes("aria-selected")).toBe("true");

    // Past the last, back to the first.
    await field.trigger("keydown", { key: "ArrowDown" });
    expect(field.attributes("aria-activedescendant")).toBe(
      options[0]!.attributes("id"),
    );
  });

  it("opens the picked one on Enter, and leaves the field empty", async () => {
    const { field, router } = await openXray();
    await type(field, "desk");

    await field.trigger("keydown", { key: "Enter" });
    await vi.dynamicImportSettled();
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/xray/device/desk_plug");
    expect(field.element.value).toBe("");
    expect(field.attributes("aria-expanded")).toBe("false");
  });

  it("opens a room by a press too", async () => {
    const { wrapper, field, router } = await openXray();
    await type(field, "kitchen");

    await wrapper.find("[data-xray-search-option=kitchen]").trigger("click");
    await vi.dynamicImportSettled();
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/xray/area/kitchen");
  });

  it("says so when nothing has that name", async () => {
    const { wrapper, field } = await openXray();
    await type(field, "attic");

    expect(wrapper.find("[data-xray-search-none]").text()).toContain(
      "xray.search.none_title",
    );
    expect(wrapper.findAll("[role=option]")).toHaveLength(0);
    // No keys to explain when there is nothing to pick.
    expect(wrapper.find(".xray-search-keys").exists()).toBe(false);
    expect(field.attributes("aria-activedescendant")).toBeUndefined();
    expect(wrapper.find("[data-xray-search] [role=status]").text()).toContain(
      "xray.search.none_title",
    );
  });

  it("closes the list on Escape, then empties the field, and keeps Escape to itself", async () => {
    const { field } = await openXray();
    await type(field, "desk");
    let reachedPage = 0;
    const count = () => (reachedPage += 1);
    document.addEventListener("keydown", count);

    await field.trigger("keydown", { key: "Escape" });
    expect(field.attributes("aria-expanded")).toBe("false");
    expect(field.element.value).toBe("desk");

    await field.trigger("keydown", { key: "Escape" });
    expect(field.element.value).toBe("");
    expect(reachedPage).toBe(0);

    // Nothing left to close: Escape is the page's again.
    await field.trigger("keydown", { key: "Escape" });
    expect(reachedPage).toBe(1);
    document.removeEventListener("keydown", count);
  });

  it("gets the focus on a slash, but not while typing in a field", async () => {
    const { field } = await openXray();
    expect(field.attributes("aria-keyshortcuts")).toBe("/");

    const slash = new KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(slash);
    expect(document.activeElement).toBe(field.element);
    expect(slash.defaultPrevented).toBe(true);

    // A slash typed in another field is a slash.
    field.element.blur();
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    const typed = new KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
    });
    other.dispatchEvent(typed);
    expect(document.activeElement).toBe(other);
    expect(typed.defaultPrevented).toBe(false);
  });

  it("leaves Ctrl K to Home Assistant, which has its own search on it", async () => {
    const { field } = await openXray();

    const pressed = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(pressed);
    expect(document.activeElement).not.toBe(field.element);
    expect(pressed.defaultPrevented).toBe(false);
  });

  it("scrolls the picked one into view, also when it goes round", async () => {
    const { wrapper, field } = await openXray();
    await type(field, "plug");
    const options = wrapper.findAll("[role=option]");

    // From the first, up goes to the last.
    await field.trigger("keydown", { key: "ArrowUp" });
    await flushPromises();
    const last = options[options.length - 1]!.element;
    expect(field.attributes("aria-activedescendant")).toBe(last.id);
    expect(last.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    const scrolled = vi.mocked(Element.prototype.scrollIntoView).mock.contexts;
    expect(scrolled[scrolled.length - 1]).toBe(last);
  });

  it("asks for the home again on every focus, away from the whole home", async () => {
    const { wrapper, field, state, callWS } = await openXray("/xray/no-room");
    await type(field, "desk");
    const asked = overviewAsks(callWS);

    await field.trigger("blur");
    await field.trigger("focusout");
    state.xray.devices.find((each) => each.id === "desk_plug")!.name =
      "Standing desk";
    await type(field, "standing");

    expect(overviewAsks(callWS)).toBe(asked + 1);
    expect(
      wrapper.find("[data-xray-search-option=desk_plug]").text(),
    ).toContain("Standing desk");
  });

  it("searches the home the whole home follows, renamed while the list is open", async () => {
    const { wrapper, field, state, callWS, tickXray } = await openXray();
    const asked = overviewAsks(callWS);
    await type(field, "desk");

    // The page has the home already: the field does not ask for its own.
    expect(overviewAsks(callWS)).toBe(asked);

    state.xray.devices.find((each) => each.id === "desk_plug")!.name =
      "Standing desk";
    tickXray();
    await flushPromises();
    await field.setValue("standing");

    expect(
      wrapper.find("[data-xray-search-option=desk_plug]").text(),
    ).toContain("Standing desk");
  });

  it("says it is looking while the home is on its way, not that nothing is there", async () => {
    let release = () => {};
    const { wrapper, field } = await openXray("/xray/no-room", (home) => {
      const answer = home.callWS.getMockImplementation()!;
      home.callWS.mockImplementation(async (message) => {
        if (message.type === "spook/xray/overview") {
          await new Promise<void>((resolve) => (release = resolve));
        }
        return answer(message);
      });
    });
    await type(field, "desk");

    expect(wrapper.find("[data-xray-search-looking]").text()).toContain(
      "xray.loading",
    );
    expect(wrapper.find("[data-xray-search-none]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-search] [role=status]").text()).toContain(
      "xray.loading",
    );

    release();
    await flushPromises();
    expect(wrapper.find("[data-xray-search-option=desk_plug]").exists()).toBe(
      true,
    );
  });

  it("says when it could not read the home, and tries again", async () => {
    const { wrapper, field, state } = await openXray(
      "/xray/no-room",
      (home) => {
        home.state.refuseXray = { code: "unknown_error", message: "Boo" };
      },
    );
    await type(field, "desk");

    const failed = wrapper.find("[data-xray-search-failed]");
    expect(failed.text()).toContain("xray.problems.failed");
    expect(failed.text()).toContain("xray.try_again");
    expect(wrapper.find("[data-xray-search-none]").exists()).toBe(false);

    // Enter, in the field, tries again.
    state.refuseXray = undefined;
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.find("[data-xray-search-option=desk_plug]").exists()).toBe(
      true,
    );
  });

  it("tries again by the button too", async () => {
    const { wrapper, field, state } = await openXray(
      "/xray/no-room",
      (home) => {
        home.state.refuseXray = { code: "unknown_error", message: "Boo" };
      },
    );
    await type(field, "desk");

    state.refuseXray = undefined;
    await wrapper.find("[data-xray-search-retry]").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-xray-search-option=desk_plug]").exists()).toBe(
      true,
    );
  });

  it("shows no old results when reading the home again fails", async () => {
    const { wrapper, field, state } = await openXray("/xray/no-room");
    await type(field, "desk");
    expect(wrapper.find("[data-xray-search-option=desk_plug]").exists()).toBe(
      true,
    );

    await field.trigger("focusout");
    state.refuseXray = { code: "unknown_error", message: "Boo" };
    await type(field, "desk");

    expect(wrapper.find("[data-xray-search-failed]").exists()).toBe(true);
    expect(wrapper.findAll("[role=option]")).toHaveLength(0);
  });

  it("reads the home itself when the whole home stops following it", async () => {
    const { wrapper, field, state, xrayUnloaded } = await openXray();
    await type(field, "desk");

    state.refuseXray = { code: "not_loaded", message: "Gone" };
    xrayUnloaded();
    await flushPromises();

    expect(wrapper.find("[data-xray-search-failed]").exists()).toBe(true);
  });

  it("picks the last one left when the home changes under the list", async () => {
    const { wrapper, field, state, tickXray } = await openXray();
    await type(field, "plug");
    await field.trigger("keydown", { key: "ArrowUp" });
    expect(field.attributes("aria-activedescendant")).toBe(
      wrapper.findAll("[role=option]")[4]!.attributes("id"),
    );

    // The last of them goes: the pond pump in the garden.
    state.xray.areas.find((area) => area.id === "garden")!.devices = [];
    state.xray.devices = state.xray.devices.filter(
      (each) => each.id !== "pond",
    );
    tickXray();
    await flushPromises();

    const options = wrapper.findAll("[role=option]");
    expect(options).toHaveLength(4);
    expect(field.attributes("aria-activedescendant")).toBe(
      options[3]!.attributes("id"),
    );
  });

  it("keeps the view it was found in", async () => {
    const { field, router } = await openXray("/xray/no-room?view=list");
    await type(field, "desk");

    await field.trigger("keydown", { key: "Enter" });
    await vi.dynamicImportSettled();
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe(
      "/xray/device/desk_plug?view=list",
    );
  });

  it("leaves the keys alone while a character is being put together", async () => {
    const { field, router } = await openXray();
    await type(field, "desk");

    await field.trigger("keydown", { key: "Enter", isComposing: true });
    await field.trigger("keydown", { key: "Escape", isComposing: true });
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/xray");
    expect(field.attributes("aria-expanded")).toBe("true");
  });

  it("goes by the latest ask, also when a read was still out", async () => {
    const releases: (() => void)[] = [];
    const { wrapper, field, state } = await openXray(
      "/xray/no-room",
      (home) => {
        const answer = home.callWS.getMockImplementation()!;
        home.callWS.mockImplementation(async (message) => {
          if (message.type === "spook/xray/overview") {
            // What the home is when asked, not when answered.
            const now = structuredClone(home.state.xray);
            await new Promise<void>((resolve) => releases.push(resolve));
            return now;
          }
          return answer(message);
        });
      },
    );
    // Whatever the page itself asked.
    releases.splice(0).forEach((release) => release());
    await flushPromises();

    await type(field, "desk");
    await field.trigger("focusout");
    state.xray.devices.find((each) => each.id === "desk_plug")!.name =
      "Standing desk";
    await type(field, "desk");

    // One read is out, from before the rename. Its answer is not shown.
    expect(releases).toHaveLength(1);
    releases.shift()!();
    await flushPromises();
    expect(wrapper.find("[data-xray-search-looking]").exists()).toBe(true);

    releases.shift()!();
    await flushPromises();
    expect(
      wrapper.find("[data-xray-search-option=desk_plug]").text(),
    ).toContain("Standing desk");
  });

  it("comes along in Spook's own panel, on X-ray's tab only", async () => {
    const { hass, state } = homeAssistant();
    state.xray = plugs();
    const { wrapper, router } = await mountPanel(hass, "/xray");

    expect(wrapper.find("[data-xray-search-field]").exists()).toBe(true);

    await router.push("/repairs/findings?view=room");
    await flushPromises();
    expect(wrapper.find("[data-xray-search-field]").exists()).toBe(false);
  });
});
