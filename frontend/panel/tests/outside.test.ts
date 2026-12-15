/**
 * Outside: the part of the Settings page that marks floors and areas, and
 * the switch beside a room in X-ray.
 */
import type { SpookPlaces } from "@spook/shared/websocket/places-list";
import type { XrayArea } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER } from "../src/composables/rules";
import { groupPlaces } from "../src/places";
import {
  homeAssistant,
  markPlace,
  mountPanel,
  xrayOverview,
} from "./home-assistant";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});
enableAutoUnmount(afterEach);

const ADMIN = { id: "frenck", name: "Frenck", is_admin: true };

const floor = (id: string, outside = false) => ({
  id,
  name: `${id} floor`,
  level: null,
  icon: null,
  outside,
});

const area = (
  id: string,
  on: string | null,
  outsideFrom: "area" | "floor" | null = null,
) => ({
  id,
  name: id,
  floor: on,
  icon: null,
  outside: outsideFrom !== null,
  outside_from: outsideFrom,
});

/**
 * A home in Home Assistant's order, not by name: the garden floor first,
 * then the ground floor. The carport on no floor, made before the others.
 */
const places = (): SpookPlaces => ({
  floors: [floor("garden", true), floor("ground"), floor("attic")],
  areas: [
    area("carport", null),
    area("porch", "ground", "area"),
    area("lawn", "garden", "floor"),
    area("kitchen", "ground"),
    // On a floor that is gone: no floor to group under.
    area("shed", "gone"),
  ],
});

/** The cards of the Outside part, by floor, with their areas. */
const cards = (wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"]) =>
  wrapper.findAll("[data-outside-group]").map((card) => ({
    floor: card.attributes("data-outside-group"),
    areas: card
      .findAll("[data-outside-area]")
      .map((row) => row.attributes("data-outside-area")),
  }));

describe("grouping the floors and areas", () => {
  it("puts areas under their floor in Home Assistant's order, those on no floor last", () => {
    const groups = groupPlaces(places());

    expect(
      groups.map((group) => [
        group.floor?.id,
        group.areas.map((each) => each.id),
      ]),
    ).toEqual([
      ["garden", ["lawn"]],
      ["ground", ["porch", "kitchen"]],
      ["attic", []],
      [undefined, ["carport", "shed"]],
    ]);
  });

  it("has no group for no floor when every area is on one", () => {
    const groups = groupPlaces({
      floors: [floor("ground")],
      areas: [area("kitchen", "ground")],
    });

    expect(groups.map((group) => group.floor?.id)).toEqual(["ground"]);
  });
});

describe("the Outside part of the Settings page", () => {
  it("shows a card per floor with its switch, and the areas on no floor last", async () => {
    const fake = homeAssistant();
    fake.state.places = places();

    const { wrapper } = await mountPanel(fake.hass, "/settings");

    expect(cards(wrapper)).toEqual([
      { floor: "garden", areas: ["lawn"] },
      { floor: "ground", areas: ["porch", "kitchen"] },
      { floor: "attic", areas: [] },
      { floor: "", areas: ["carport", "shed"] },
    ]);
    const garden = wrapper.find("[data-outside-floor=garden]");
    expect(garden.attributes("aria-checked")).toBe("true");
    expect(
      wrapper.find("[data-outside-floor=ground]").attributes("aria-checked"),
    ).toBe("false");
    // The areas on no floor have no floor to switch.
    expect(
      wrapper
        .find('[data-outside-group=""]')
        .find("[data-outside-floor]")
        .exists(),
    ).toBe(false);
    expect(wrapper.find("[data-outside-no-areas]").exists()).toBe(true);
  });

  it("holds an area on a floor that is outside on, by its floor", async () => {
    const fake = homeAssistant();
    fake.state.places = places();

    const { wrapper } = await mountPanel(fake.hass, "/settings");

    const lawn = wrapper.find("[data-outside-area=lawn]");
    const lawnSwitch = lawn.find("[role=switch]");
    expect(lawnSwitch.attributes("aria-checked")).toBe("true");
    expect(lawnSwitch.attributes("disabled")).toBeDefined();
    expect(lawn.find("[data-outside-by-floor]").text()).toBe(
      "<component.spook.config_panel.settings_page.outside.by_floor>",
    );
    // A screen reader hears what the switch is for, and why it is held on.
    expect(lawnSwitch.attributes("aria-label")).toBe(
      '<component.spook.config_panel.settings_page.outside.area_label {"area":"lawn"}>',
    );
    expect(lawnSwitch.attributes("aria-describedby")).toBe(
      lawn.find("[data-outside-by-floor]").attributes("id"),
    );
    expect(
      wrapper.find("[data-outside-floor=garden]").attributes("aria-label"),
    ).toBe(
      '<component.spook.config_panel.settings_page.outside.floor_label {"floor":"garden floor"}>',
    );

    // Marked itself: on, and free to switch off.
    const porch = wrapper.find("[data-outside-area=porch]");
    expect(porch.find("[role=switch]").attributes("aria-checked")).toBe("true");
    expect(porch.find("[role=switch]").attributes("disabled")).toBeUndefined();
    expect(porch.find("[data-outside-by-floor]").exists()).toBe(false);
    expect(porch.find("[role=switch]").attributes("aria-label")).toBe(
      '<component.spook.config_panel.settings_page.outside.area_label {"area":"porch"}>',
    );
    expect(
      porch.find("[role=switch]").attributes("aria-describedby"),
    ).toBeUndefined();
  });

  it("marks an area, and a floor holds its areas once marked", async () => {
    const fake = homeAssistant();
    fake.state.places = places();
    const { wrapper } = await mountPanel(fake.hass, "/settings");

    await wrapper
      .find("[data-outside-area=kitchen]")
      .find("[role=switch]")
      .trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "area",
      place_id: "kitchen",
      outside: true,
    });
    expect(
      wrapper
        .find("[data-outside-area=kitchen]")
        .find("[role=switch]")
        .attributes("aria-checked"),
    ).toBe("true");

    await wrapper.find("[data-outside-floor=attic]").trigger("click");
    await wrapper.find("[data-outside-floor=garden]").trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "floor",
      place_id: "garden",
      outside: false,
    });
    const lawnSwitch = wrapper
      .find("[data-outside-area=lawn]")
      .find("[role=switch]");
    expect(lawnSwitch.attributes("aria-checked")).toBe("false");
    expect(lawnSwitch.attributes("disabled")).toBeUndefined();
    expect(fake.state.places.floors.map((each) => each.outside)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("leaves the switch as it was when the change is refused", async () => {
    const fake = homeAssistant();
    fake.state.places = places();
    fake.state.refusePlaceUpdate = { code: "not_found", message: "Gone." };
    const { wrapper } = await mountPanel(fake.hass, "/settings");

    await wrapper
      .find("[data-outside-area=kitchen]")
      .find("[role=switch]")
      .trigger("click");
    await flushPromises();

    expect(
      wrapper
        .find("[data-outside-area=kitchen]")
        .find("[role=switch]")
        .attributes("aria-checked"),
    ).toBe("false");
  });

  it("asks again when Spook was not there yet, without a toast", async () => {
    vi.useFakeTimers();
    const fake = homeAssistant();
    fake.state.places = places();
    fake.state.refusePlaceUpdate = { code: "not_loaded", message: "Reloading" };
    const { wrapper } = await mountPanel(fake.hass, "/settings");
    const kitchen = () =>
      wrapper.find("[data-outside-area=kitchen]").find("[role=switch]");

    await kitchen().trigger("click");
    await flushPromises();

    // Not refused, only asked too early: no toast, and the switch waits.
    expect(document.body.textContent).not.toContain("Reloading");
    expect(kitchen().attributes("disabled")).toBeDefined();

    fake.state.refusePlaceUpdate = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(
      fake.callWS.mock.calls.filter(
        ([message]) => message.type === "spook/places/update",
      ),
    ).toHaveLength(2);
    expect(kitchen().attributes("aria-checked")).toBe("true");
    expect(kitchen().attributes("disabled")).toBeUndefined();
  });

  it("follows a change made elsewhere, on a tick of floors or areas", async () => {
    const fake = homeAssistant();
    fake.state.places = places();

    const { wrapper } = await mountPanel(fake.hass, "/settings");
    const porchSwitch = () =>
      wrapper.find("[data-outside-area=porch]").find("[role=switch]");
    expect(porchSwitch().attributes("aria-checked")).toBe("true");

    // Taken back by an AI agent, or in another tab.
    fake.state.places = markPlace(fake.state.places, "area", "porch", false);
    const asked = () =>
      fake.callWS.mock.calls.filter(
        ([message]) =>
          (message as { type: string }).type === "spook/places/list",
      ).length;
    const before = asked();

    // A tick about something else asks nothing.
    fake.tickXray({ changed: ["states"], areas: ["porch"] });
    await flushPromises();
    expect(asked()).toBe(before);
    expect(porchSwitch().attributes("aria-checked")).toBe("true");

    fake.tickXray({ changed: ["areas"], areas: ["porch"] });
    await flushPromises();
    expect(asked()).toBe(before + 1);
    expect(porchSwitch().attributes("aria-checked")).toBe("false");
  });

  it("says so when the home has no floors or areas", async () => {
    const { wrapper } = await mountPanel(homeAssistant().hass, "/settings");

    expect(wrapper.find("[data-outside-empty]").exists()).toBe(true);
  });
});

describe("the Outside switch beside a room in X-ray", () => {
  const room = (outsideFrom: "area" | "floor" | null): XrayArea => ({
    id: "living",
    name: "Living room",
    floor: "ground",
    icon: null,
    outside: outsideFrom !== null,
    outside_from: outsideFrom,
    devices: [],
  });

  /** A home of one room, opened in X-ray, as an administrator or not. */
  const openRoom = async (
    outsideFrom: "area" | "floor" | null,
    admin = true,
    empty = false,
  ) => {
    const fake = homeAssistant();
    fake.hass.user = admin ? ADMIN : { ...ADMIN, is_admin: false };
    fake.state.xray = xrayOverview({
      floors: [
        {
          id: "ground",
          name: "Ground floor",
          level: 0,
          icon: null,
          outside: outsideFrom === "floor",
          position: 0,
          areas: ["living"],
        },
      ],
      areas: [room(outsideFrom)],
    });
    // The same home as Spook's places, for what it answers a mark with.
    fake.state.places = {
      floors: [floor("ground", outsideFrom === "floor")],
      areas: [area("living", "ground", outsideFrom)],
    };
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
      message.type === "spook/xray/area"
        ? // A room with nothing in it shows no side at all.
          structuredClone(
            areaAnswer({ devices: empty ? [] : [areaDevice("lamp")] }),
          )
        : faked(message)) as typeof faked);
    const { wrapper } = await mountPanel(fake.hass, "/xray/area/living");
    return { fake, wrapper };
  };

  it("marks the room outside, and takes it back", async () => {
    const { fake, wrapper } = await openRoom(null);

    const outside = wrapper.find("[data-xray-outside]");
    expect(outside.find("[role=switch]").attributes("aria-checked")).toBe(
      "false",
    );
    await outside.find("[role=switch]").trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "area",
      place_id: "living",
      outside: true,
    });
    // Until Spook's tick brings the overview again, it shows what was saved.
    expect(
      wrapper
        .find("[data-xray-outside]")
        .find("[role=switch]")
        .attributes("aria-checked"),
    ).toBe("true");

    // The tick: the overview says so now.
    fake.state.xray = xrayOverview({
      ...fake.state.xray,
      areas: [room("area")],
    });
    fake.tickXray({ changed: ["areas"], areas: ["living"] });
    await flushPromises();
    await wrapper
      .find("[data-xray-outside]")
      .find("[role=switch]")
      .trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "area",
      place_id: "living",
      outside: false,
    });
  });

  it("holds the switch on when the room is outside by its floor", async () => {
    const { fake, wrapper } = await openRoom("floor");

    const outside = wrapper.find("[data-xray-outside]");
    const toggle = outside.find("[role=switch]");
    expect(toggle.attributes("aria-checked")).toBe("true");
    expect(toggle.attributes("disabled")).toBeDefined();
    expect(outside.find("[data-xray-outside-why]").text()).toBe(
      "<component.spook.config_panel.xray.room.side.outside.by_floor>",
    );
    // Named by its label, and the reason it is held on is read with it.
    expect(outside.find("label").attributes("for")).toBe(
      toggle.attributes("id"),
    );
    expect(outside.find("label").text()).toBe(
      "<component.spook.config_panel.xray.room.side.outside.name>",
    );
    expect(toggle.attributes("aria-describedby")).toBe(
      outside.find("[data-xray-outside-why]").attributes("id"),
    );

    await toggle.trigger("click");
    await flushPromises();
    expect(fake.callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "spook/places/update" }),
    );
  });

  it("stays on, by its floor, when the room's own mark is taken back", async () => {
    const { fake, wrapper } = await openRoom("area");
    // Marked itself, on a floor that is outside too.
    fake.state.places = {
      floors: [floor("ground", true)],
      areas: [area("living", "ground", "area")],
    };

    await wrapper
      .find("[data-xray-outside]")
      .find("[role=switch]")
      .trigger("click");
    await flushPromises();

    // Spook's answer, before any tick: still outside, now by its floor.
    const outside = wrapper.find("[data-xray-outside]");
    const toggle = outside.find("[role=switch]");
    expect(toggle.attributes("aria-checked")).toBe("true");
    expect(toggle.attributes("disabled")).toBeDefined();
    expect(outside.find("[data-xray-outside-why]").text()).toBe(
      "<component.spook.config_panel.xray.room.side.outside.by_floor>",
    );
  });

  it("keeps a mark asked too early while Spook reloads, and asks again", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = await openRoom(null);
    fake.state.refusePlaceUpdate = { code: "not_loaded", message: "Reloading" };

    await wrapper
      .find("[data-xray-outside]")
      .find("[role=switch]")
      .trigger("click");
    await flushPromises();
    // X-ray goes as well: the page says so, in place of the room and its
    // switch. The mark is the page's, so it still waits.
    fake.state.refuseXray = { code: "not_loaded", message: "Reloading" };
    fake.xrayUnloaded();
    await flushPromises();
    expect(wrapper.find("[data-xray-outside]").exists()).toBe(false);

    fake.state.refusePlaceUpdate = undefined;
    fake.state.refuseXray = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(
      fake.callWS.mock.calls.filter(
        ([message]) => message.type === "spook/places/update",
      ),
    ).toHaveLength(2);
    expect(fake.state.places.areas[0]).toMatchObject({
      id: "living",
      outside: true,
      outside_from: "area",
    });
    expect(document.body.textContent).not.toContain("Reloading");
  });

  it("is there in a room with nothing to draw, like an empty garden", async () => {
    const { fake, wrapper } = await openRoom(null, true, true);

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(true);
    await wrapper
      .find("[data-xray-empty] [data-xray-outside] [role=switch]")
      .trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "area",
      place_id: "living",
      outside: true,
    });
  });

  it("is not there for somebody who is not an administrator", async () => {
    const { wrapper } = await openRoom(null, false);

    expect(wrapper.find("[data-xray-room-side]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-outside]").exists()).toBe(false);
  });
});

describe("the Outside switch beside a floor in X-ray", () => {
  /** A home of a floor with a room, or none, on its page in Rooms. */
  const openFloor = async (outside: boolean, admin = true, empty = false) => {
    const fake = homeAssistant();
    fake.hass.user = admin ? ADMIN : { ...ADMIN, is_admin: false };
    fake.state.xray = xrayOverview({
      floors: [
        {
          id: "yard",
          name: "Yard",
          level: 0,
          icon: null,
          outside,
          position: 0,
          areas: empty ? [] : ["lawn"],
        },
      ],
      areas: empty
        ? []
        : [
            {
              id: "lawn",
              name: "Lawn",
              floor: "yard",
              icon: null,
              outside,
              outside_from: outside ? "floor" : null,
              devices: [],
            },
          ],
    });
    fake.state.places = {
      floors: [floor("yard", outside)],
      areas: empty ? [] : [area("lawn", "yard", outside ? "floor" : null)],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/yard?view=picture",
    );
    await flushPromises();
    return { fake, wrapper };
  };

  it("marks the floor outside, and takes it back", async () => {
    const { fake, wrapper } = await openFloor(false);

    const outside = wrapper.find("[data-xray-floor-outside]");
    expect(outside.text()).toContain(
      "<component.spook.config_panel.xray.floor.side.outside.name>",
    );
    expect(outside.find("[data-xray-floor-outside-why]").text()).toBe(
      "<component.spook.config_panel.xray.floor.side.outside.description>",
    );
    const toggle = () =>
      wrapper.find("[data-xray-floor-outside] [role=switch]");
    expect(toggle().attributes("aria-checked")).toBe("false");
    await toggle().trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "floor",
      place_id: "yard",
      outside: true,
    });
    expect(toggle().attributes("aria-checked")).toBe("true");

    await toggle().trigger("click");
    await flushPromises();

    expect(fake.callWS).toHaveBeenCalledWith({
      type: "spook/places/update",
      kind: "floor",
      place_id: "yard",
      outside: false,
    });
  });

  it("keeps a mark asked too early while Spook reloads, and asks again", async () => {
    vi.useFakeTimers();
    const { fake, wrapper } = await openFloor(false);
    fake.state.refusePlaceUpdate = { code: "not_loaded", message: "Reloading" };

    await wrapper
      .find("[data-xray-floor-outside] [role=switch]")
      .trigger("click");
    await flushPromises();
    // X-ray goes as well: the page says so, in place of the floor and its
    // switch. The mark is the page's, so it still waits.
    fake.state.refuseXray = { code: "not_loaded", message: "Reloading" };
    fake.xrayUnloaded();
    await flushPromises();
    expect(wrapper.find("[data-xray-floor-outside]").exists()).toBe(false);

    fake.state.refusePlaceUpdate = undefined;
    fake.state.refuseXray = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(
      fake.callWS.mock.calls.filter(
        ([message]) => message.type === "spook/places/update",
      ),
    ).toHaveLength(2);
    expect(fake.state.places.floors[0]).toMatchObject({
      id: "yard",
      outside: true,
    });
    expect(document.body.textContent).not.toContain("Reloading");
  });

  it("is there on a floor with no areas yet", async () => {
    const { wrapper } = await openFloor(true, true, true);

    expect(wrapper.find("[data-xray-floor-empty]").exists()).toBe(true);
    expect(
      wrapper
        .find("[data-xray-floor-outside] [role=switch]")
        .attributes("aria-checked"),
    ).toBe("true");
  });

  it("is not there for somebody who is not an administrator", async () => {
    for (const empty of [false, true]) {
      const { wrapper } = await openFloor(false, false, empty);

      expect(wrapper.find("[data-xray-floor-outside]").exists()).toBe(false);
      wrapper.unmount();
    }
  });
});
