import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHass } from "../../shared/tests/fake-hass";
import { SETTLE_FOR } from "../src/composables/exclusions";
import { RETRY_AFTER } from "../src/composables/rules";
import { groupExclusions, pathOf } from "../src/exclusions";
import { homeAssistant, mountPanel, rule } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const state = (entityId: string, friendlyName: string) => ({
  entity_id: entityId,
  state: "on",
  attributes: { friendly_name: friendlyName },
  last_changed: "",
  last_updated: "",
});

const house = () =>
  fakeHass({
    states: {
      "light.bed": state("light.bed", "Bed light"),
      "automation.wake": state("automation.wake", "Alarm clock"),
    },
    entities: {
      "light.bed": { entity_id: "light.bed" },
      "automation.wake": { entity_id: "automation.wake" },
    },
    devices: {
      heatpump: {
        id: "heatpump",
        name: "HeatPump",
        name_by_user: "Warmth",
        manufacturer: "Acme",
        model: "HP 9000",
      },
      bare: { id: "bare", name: "Bare" },
    },
    areas: {
      kitchen: { area_id: "kitchen", name: "Kitchen" },
      attic: { area_id: "attic", name: "Attic" },
    },
  });

describe("grouping what carries the label", () => {
  it("groups by kind, areas first, each sorted by name", () => {
    const groups = groupExclusions(
      {
        label_id: "excluded_from_spook",
        entities: ["light.bed", "automation.wake"],
        devices: ["heatpump", "bare"],
        areas: ["kitchen", "attic"],
      },
      house(),
    );

    expect(
      groups.map((group) => [
        group.kind,
        group.things.map((thing) => thing.name),
      ]),
    ).toEqual([
      ["area", ["Attic", "Kitchen"]],
      ["device", ["Bare", "Warmth"]],
      ["entity", ["Alarm clock", "Bed light"]],
    ]);
  });

  it("leaves out a kind nothing of carries the label", () => {
    const groups = groupExclusions(
      { label_id: "x", entities: [], devices: [], areas: ["kitchen"] },
      house(),
    );

    expect(groups.map((group) => group.kind)).toEqual(["area"]);
  });

  it("says what a thing is: the entity ID, a device's maker and model", () => {
    const [devices, entities] = groupExclusions(
      {
        label_id: "x",
        entities: ["light.bed"],
        devices: ["heatpump", "bare"],
        areas: [],
      },
      house(),
    );

    expect(devices!.things.map((thing) => thing.detail)).toEqual([
      undefined,
      "Acme · HP 9000",
    ]);
    expect(entities!.things[0]!.detail).toBe("light.bed");
  });

  it("names what the frontend does not know by its ID, once", () => {
    // A disabled entity carries the label, and is not in `hass`. A device
    // or an area gone a moment before the answer came, likewise.
    const groups = groupExclusions(
      {
        label_id: "x",
        entities: ["sensor.disabled"],
        devices: ["gone"],
        areas: ["gone_too"],
      },
      house(),
    );

    expect(groups.flatMap((group) => group.things)).toEqual([
      expect.objectContaining({
        id: "gone_too",
        name: "gone_too",
        known: false,
      }),
      expect.objectContaining({ id: "gone", name: "gone", known: false }),
      {
        kind: "entity",
        id: "sensor.disabled",
        name: "sensor.disabled",
        detail: undefined,
        known: false,
      },
    ]);
  });

  it("goes to the page of a device or an area, not of an entity", () => {
    const [areas, devices, entities] = groupExclusions(
      {
        label_id: "x",
        entities: ["light.bed"],
        devices: ["heatpump"],
        areas: ["kitchen"],
      },
      house(),
    );

    expect(pathOf(areas!.things[0]!)).toBe("/config/areas/area/kitchen");
    expect(pathOf(devices!.things[0]!)).toBe("/config/devices/device/heatpump");
    expect(pathOf(entities!.things[0]!)).toBeUndefined();
  });
});

describe("the exclusions page", () => {
  it("shows the label by the name this home gave it", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.labels = [{ label_id: "excluded_from_spook", name: "Niet voor Spook" }];

    const { wrapper } = await mountPanel(hass, "/exclusions");

    expect(wrapper.find("[data-label]").text()).toBe("Niet voor Spook");
    expect(wrapper.find("[data-gone]").exists()).toBe(false);
  });

  it("shows the ghost while nothing carries the label", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/exclusions");

    expect(wrapper.find("[data-empty]").exists()).toBe(true);
    expect(wrapper.find("[data-kind]").exists()).toBe(false);
  });

  it("says the label is gone, and shows no ghost for it", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.exclusions = { label_id: null, entities: [], devices: [], areas: [] };
    ha.labels = [];

    const { wrapper } = await mountPanel(hass, "/exclusions");

    expect(wrapper.find("[data-gone]").exists()).toBe(true);
    expect(wrapper.find("[data-label]").exists()).toBe(false);
    expect(wrapper.find("[data-empty]").exists()).toBe(false);
  });

  it("lists what carries the label, by kind, everything in it said", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.exclusions = {
      label_id: "excluded_from_spook",
      entities: ["light.bed"],
      devices: ["heatpump"],
      areas: ["kitchen"],
    };

    const { wrapper } = await mountPanel(hass, "/exclusions");

    expect(
      wrapper
        .findAll("[data-kind]")
        .map((card) => card.attributes("data-kind")),
    ).toEqual(["area", "device", "entity"]);
    expect(wrapper.findAll("[data-everything]")).toHaveLength(2);
    expect(
      wrapper.find('[data-thing="light.bed"] [data-everything]').exists(),
    ).toBe(false);
  });

  it("follows the registries: a label taken off shows without a reload", async () => {
    vi.useFakeTimers();
    const { hass, state: ha, fireEvent, callWS } = homeAssistant();
    ha.exclusions = {
      label_id: "excluded_from_spook",
      entities: ["light.bed"],
      devices: [],
      areas: [],
    };
    const { wrapper } = await mountPanel(hass, "/exclusions");
    expect(wrapper.find('[data-thing="light.bed"]').exists()).toBe(true);

    ha.exclusions = { ...ha.exclusions, entities: [] };
    // A bulk edit is many events, and one ask.
    fireEvent("entity_registry_updated");
    fireEvent("entity_registry_updated");
    fireEvent("device_registry_updated");
    const asked = () =>
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/exclusions/list",
      ).length;
    const before = asked();
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();

    expect(asked()).toBe(before + 1);
    expect(wrapper.find('[data-thing="light.bed"]').exists()).toBe(false);
  });

  it("follows the label: renamed, then removed", async () => {
    vi.useFakeTimers();
    const { hass, state: ha, fireEvent } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/exclusions");

    ha.labels = [{ label_id: "excluded_from_spook", name: "Spook, hands off" }];
    fireEvent("label_registry_updated");
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();
    expect(wrapper.find("[data-label]").text()).toBe("Spook, hands off");

    ha.labels = [];
    ha.exclusions = { label_id: null, entities: [], devices: [], areas: [] };
    fireEvent("label_registry_updated");
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();
    expect(wrapper.find("[data-gone]").exists()).toBe(true);
  });

  it("waits for a Spook that is not there yet, and asks again", async () => {
    vi.useFakeTimers();
    const { hass, state: ha } = homeAssistant();
    ha.refuseExclusions = { code: "not_set_up", message: "Not yet" };

    const { wrapper } = await mountPanel(hass, "/exclusions");
    expect(wrapper.find("[data-problem]").text()).toContain(
      "exclusions_page.problems.not_set_up",
    );

    ha.refuseExclusions = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
  });

  it("opens where the label comes off, in Home Assistant itself", async () => {
    const navigate = vi.fn();
    const dispatchEvent = vi.fn();
    const parent = {
      customPanel: { navigate, dispatchEvent },
      CustomEvent,
    } as unknown as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(
      parent as Window & typeof globalThis,
    );
    const { hass, state: ha } = homeAssistant();
    ha.exclusions = {
      label_id: "excluded_from_spook",
      // A disabled one: not in `hass`, and its settings open all the same.
      entities: ["sensor.disabled"],
      devices: ["heatpump"],
      areas: ["kitchen"],
    };
    const { wrapper } = await mountPanel(hass, "/exclusions");

    await wrapper.find('[data-thing="kitchen"] [data-open]').trigger("click");
    await wrapper.find('[data-thing="heatpump"] [data-open]').trigger("click");
    await wrapper
      .find('[data-thing="sensor.disabled"] [data-open]')
      .trigger("click");
    await wrapper.find("[data-manage-labels]").trigger("click");

    expect(navigate.mock.calls).toEqual([
      ["/config/areas/area/kitchen"],
      ["/config/devices/device/heatpump"],
      ["/config/labels"],
    ]);
    expect(dispatchEvent).toHaveBeenCalledOnce();
    const event = dispatchEvent.mock.calls[0]![0] as CustomEvent;
    expect(event.type).toBe("hass-more-info");
    expect(event.bubbles && event.composed).toBe(true);
    expect(event.detail).toEqual({
      entityId: "sensor.disabled",
      view: "settings",
    });
    vi.restoreAllMocks();
  });

  it("leaves a link be outside Home Assistant", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.exclusions = {
      label_id: "excluded_from_spook",
      entities: [],
      devices: [],
      areas: ["kitchen"],
    };
    const { wrapper } = await mountPanel(hass, "/exclusions");

    const link = wrapper.find('[data-thing="kitchen"] a[data-open]');
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.element.dispatchEvent(click);

    // No Home Assistant around it, like in `npm run dev`: the link opens.
    expect(click.defaultPrevented).toBe(false);
    expect(link.attributes("href")).toBe("/config/areas/area/kitchen");
  });

  it("stops listening when the page goes", async () => {
    const { hass, listensTo } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/exclusions");
    expect(listensTo("label_registry_updated")).toBe(true);

    wrapper.unmount();
    await flushPromises();

    expect(listensTo("label_registry_updated")).toBe(false);
  });
});

describe("the label on the rules page", () => {
  it("says quietly which rules the label does not reach", async () => {
    const { hass } = homeAssistant(
      [],
      [
        rule({ rule_id: "reached" }),
        rule({ rule_id: "not_reached", excludable: false }),
      ],
    );

    const { wrapper } = await mountPanel(hass, "/rules");

    expect(
      wrapper.find('[data-rule="reached"] [data-not-excludable]').exists(),
    ).toBe(false);
    expect(
      wrapper.find('[data-rule="not_reached"] [data-not-excludable]').exists(),
    ).toBe(true);
  });

  it("says what the label kept out of the last look, when it counts", async () => {
    const look = {
      finished: "2026-11-29T12:00:00+00:00",
      outcome: "fine" as const,
      detail: null,
    };
    const { hass } = homeAssistant(
      [],
      [
        rule({
          rule_id: "counted",
          last_look: { ...look, left_out: 3 } as typeof look,
        }),
        rule({
          rule_id: "none",
          last_look: { ...look, left_out: 0 } as typeof look,
        }),
        // A Spook that does not count yet.
        rule({ rule_id: "older", last_look: look }),
      ],
    );

    const { wrapper } = await mountPanel(hass, "/rules");

    expect(
      wrapper.find('[data-rule="counted"] [data-left-out]').text(),
    ).toContain('exclusions_page.left_out {"count":3}');
    expect(wrapper.find('[data-rule="none"] [data-left-out]').exists()).toBe(
      false,
    );
    expect(wrapper.find('[data-rule="older"] [data-left-out]').exists()).toBe(
      false,
    );
  });
});
