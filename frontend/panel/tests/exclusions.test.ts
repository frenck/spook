import type { HomeAssistant } from "@spook/shared/hass";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHass } from "../../shared/tests/fake-hass";
import { SETTLE_FOR } from "../src/composables/exclusions";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  candidatesOf,
  groupExclusions,
  isReported,
  pathOf,
  reachOf,
} from "../src/exclusions";
import { homeAssistant, listed, mountPanel, rule } from "./home-assistant";

/** Gives a test's Home Assistant the devices and areas of `house`. */
const knowAll = (hass: HomeAssistant) => {
  const known = house();
  hass.states = known.states;
  hass.entities = known.entities;
  hass.devices = known.devices;
  hass.areas = known.areas;
};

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
        excluded: listed(),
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
      {
        label_id: "x",
        entities: [],
        devices: [],
        areas: ["kitchen"],
        excluded: listed(),
      },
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
        excluded: listed(),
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
        excluded: listed(),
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
        raw: true,
        detail: undefined,
        known: false,
        listed: false,
        viaLabel: true,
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
        excluded: listed(),
      },
      house(),
    );

    expect(pathOf(areas!.things[0]!)).toBe("/config/areas/area/kitchen");
    expect(pathOf(devices!.things[0]!)).toBe("/config/devices/device/heatpump");
    expect(pathOf(entities!.things[0]!)).toBeUndefined();
  });
});

describe("what Spook skips, on the Settings page", () => {
  it("is a part of Settings, and the old tab's address lands there", async () => {
    const { hass } = homeAssistant();

    const { wrapper, router } = await mountPanel(hass, "/exclusions");

    expect(router.currentRoute.value.fullPath).toBe(
      "/settings?section=skipped",
    );
    expect(wrapper.find('[data-section="skipped"] [data-empty]').exists()).toBe(
      true,
    );
  });

  it("shows the label by the name this home gave it", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.labels = [{ label_id: "excluded_from_spook", name: "Niet voor Spook" }];

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(wrapper.find("[data-label]").text()).toBe("Niet voor Spook");
    expect(wrapper.find("[data-gone]").exists()).toBe(false);
  });

  it("shows the ghost while nothing carries the label", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(wrapper.find("[data-empty]").exists()).toBe(true);
    expect(wrapper.find("[data-kind]").exists()).toBe(false);
  });

  it("says calmly the label is gone, and the list still works", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.exclusions = {
      label_id: null,
      entities: [],
      devices: [],
      areas: [],
      excluded: listed(),
    };
    ha.labels = [];

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(wrapper.find("[data-gone]").exists()).toBe(true);
    expect(wrapper.find("[data-label]").exists()).toBe(false);
    expect(wrapper.find("[data-make-label]").exists()).toBe(true);
    // Nothing is broken: no warning, and the list is there as ever.
    expect(wrapper.html()).not.toContain("text-warning");
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
  });

  it("lists what carries the label, by kind, everything in it said", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.exclusions = {
      label_id: "excluded_from_spook",
      entities: ["light.bed"],
      devices: ["heatpump"],
      areas: ["kitchen"],
      excluded: listed(),
    };

    knowAll(hass);
    const { wrapper } = await mountPanel(hass, "/settings");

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
      excluded: listed(),
    };
    const { wrapper } = await mountPanel(hass, "/settings");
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
    const { wrapper } = await mountPanel(hass, "/settings");

    ha.labels = [{ label_id: "excluded_from_spook", name: "Spook, hands off" }];
    fireEvent("label_registry_updated");
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();
    expect(wrapper.find("[data-label]").text()).toBe("Spook, hands off");

    ha.labels = [];
    ha.exclusions = {
      label_id: null,
      entities: [],
      devices: [],
      areas: [],
      excluded: listed(),
    };
    fireEvent("label_registry_updated");
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();
    expect(wrapper.find("[data-gone]").exists()).toBe(true);
  });

  it("waits for a Spook that is not there yet, and asks again", async () => {
    vi.useFakeTimers();
    const { hass, state: ha } = homeAssistant();
    ha.refuseExclusions = { code: "not_set_up", message: "Not yet" };

    const { wrapper } = await mountPanel(hass, "/settings");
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
      excluded: listed(),
      // A disabled one: not in `hass`, and its settings open all the same.
      entities: ["sensor.disabled"],
      devices: ["heatpump"],
      areas: ["kitchen"],
    };
    const { wrapper } = await mountPanel(hass, "/settings");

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
      excluded: listed(),
    };
    const { wrapper } = await mountPanel(hass, "/settings");

    const link = wrapper.find('[data-thing="kitchen"] a[data-open]');
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.element.dispatchEvent(click);

    // No Home Assistant around it, like in `npm run dev`: the link opens.
    expect(click.defaultPrevented).toBe(false);
    expect(link.attributes("href")).toBe("/config/areas/area/kitchen");
  });

  it("stops listening when the page goes", async () => {
    const { hass, listensTo } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");
    expect(listensTo("label_registry_updated")).toBe(true);

    wrapper.unmount();
    await flushPromises();

    expect(listensTo("label_registry_updated")).toBe(false);
  });
});

describe("Spook's own list, without the page", () => {
  const answer = (excluded = listed()) => ({
    label_id: "x",
    entities: ["light.bed"],
    devices: [],
    areas: [],
    excluded,
  });

  it("shows what is on the list and carries the label as one row", () => {
    const [entities] = groupExclusions(
      answer(listed({ entities: ["light.bed", "automation.wake"] })),
      house(),
    );

    expect(
      entities!.things.map(({ id, listed, viaLabel }) => [
        id,
        listed,
        viaLabel,
      ]),
    ).toEqual([
      ["automation.wake", true, false],
      ["light.bed", true, true],
    ]);
  });

  it("names what a registry knows, and says what nothing has", () => {
    const names = {
      dashboard: new Map([
        ["lovelace", { name: "Overview", detail: "/lovelace" }],
      ]),
    };

    const [dashboards, resources] = groupExclusions(
      answer(
        listed({
          dashboards: ["lovelace", "shed"],
          dashboard_resources: ["module|/local/card.js"],
        }),
      ),
      house(),
      names,
    ).filter((group) => group.kind !== "entity");

    expect(dashboards!.things).toEqual([
      expect.objectContaining({
        id: "lovelace",
        name: "Overview",
        known: true,
      }),
      expect.objectContaining({ id: "shed", raw: true, known: false }),
    ]);
    // No registry to ask: the ID is the name, and nobody says it is gone.
    expect(resources!.things).toEqual([
      expect.objectContaining({ raw: true, known: true }),
    ]);
  });

  it("does not call a thing gone when its names could not be asked", () => {
    const [floors] = groupExclusions(
      { ...answer(listed({ floors: ["upstairs"] })), entities: [] },
      house(),
      {},
    );

    expect(floors!.things[0]).toEqual(
      expect.objectContaining({ name: "upstairs", raw: true, known: true }),
    );
  });

  it("offers what is not on the list yet, by name", () => {
    const candidates = candidatesOf(
      "entity",
      answer(listed({ entities: ["automation.wake"] })),
      house(),
      {},
    );

    expect(candidates.map((candidate) => candidate.name)).toEqual([
      "Bed light",
    ]);

    // One only the registry knows, like of an integration not loaded now.
    const known = house();
    known.entities["sensor.unloaded"] = { entity_id: "sensor.unloaded" };
    expect(
      candidatesOf("entity", answer(), known, {}).map(
        (candidate) => candidate.id,
      ),
    ).toContain("sensor.unloaded");
    expect(isReported("automation.wake")).toBe(true);
    expect(isReported("light.bed")).toBe(false);
  });
});

/** Selects the option of the open dialog that holds this text. */
const select = async (text: string) => {
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (element) => element.textContent?.includes(text),
  ) as HTMLElement | undefined;
  expect(option, text).toBeDefined();
  option!.click();
  await flushPromises();
};

describe("changing the list on the page", () => {
  it("takes a thing off the list with one select, no questions", async () => {
    const { hass, state: ha, callWS } = homeAssistant();
    knowAll(hass);
    ha.exclusions.entities = ["light.bed"];
    ha.exclusions.excluded = listed({
      entities: ["automation.wake", "light.bed"],
    });
    const { wrapper } = await mountPanel(hass, "/settings");

    // Only what is on the list has a button. The label comes off elsewhere.
    expect(wrapper.findAll("[data-remove]")).toHaveLength(2);
    expect(
      wrapper.find('[data-thing="light.bed"] [data-via-label]').exists(),
    ).toBe(true);

    await wrapper
      .find('[data-thing="automation.wake"] [data-remove]')
      .trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/remove",
      kind: "entity",
      thing_id: "automation.wake",
    });
    expect(wrapper.find('[data-thing="automation.wake"]').exists()).toBe(false);

    // Off the list, still carrying the label: the row stays, its button goes.
    await wrapper
      .find('[data-thing="light.bed"] [data-remove]')
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-thing="light.bed"]').exists()).toBe(true);
    expect(
      wrapper.find('[data-thing="light.bed"] [data-remove]').exists(),
    ).toBe(false);
  });

  it("takes off a kind the dialog cannot add, like a folder in www", async () => {
    const { hass, state: ha, callWS } = homeAssistant();
    ha.exclusions.excluded = listed({ www_folders: ["old-cards"] });
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper
      .find('[data-thing="old-cards"] [data-remove]')
      .trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/remove",
      kind: "www_folder",
      thing_id: "old-cards",
    });
    expect(wrapper.find('[data-thing="old-cards"]').exists()).toBe(false);
  });

  it("calls nothing gone on names it could not ask", async () => {
    vi.useFakeTimers();
    const { hass, state: ha } = homeAssistant();
    ha.exclusions.excluded = listed({ dashboards: ["lovelace"] });
    const { wrapper } = await mountPanel(hass, "/settings");
    expect(wrapper.find('[data-thing="lovelace"] [data-name]').text()).toBe(
      "<component.spook.config_panel.exclusions_page.default_dashboard>",
    );

    // Put on the list in another tab, and the names cannot be asked now:
    // the names from before do not know it, and must not call it gone.
    ha.exclusions.excluded = listed({
      dashboards: ["dashboard-new", "lovelace"],
    });
    ha.refuseDashboards = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();

    expect(wrapper.find('[data-thing="dashboard-new"]').exists()).toBe(true);
    expect(
      wrapper.find('[data-thing="dashboard-new"] [data-not-loaded]').exists(),
    ).toBe(false);
  });

  it("says so when Home Assistant refuses, and keeps the row", async () => {
    const { hass, state: ha } = homeAssistant();
    ha.exclusions.excluded = listed({ dashboards: ["shed"] });
    ha.refuseChange = { code: "unauthorized", message: "Not an admin" };
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper.find('[data-thing="shed"] [data-remove]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-thing="shed"]').exists()).toBe(true);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "<component.spook.config_panel.exclusions_page.refused>",
      ),
    );
  });

  it("keeps something out: first the kind, then the thing", async () => {
    const { hass, state: ha, callWS } = homeAssistant();
    ha.dashboards = [{ url_path: "dashboard-shed", title: "Shed" }];
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper.find("[data-keep-out-open]").trigger("click");
    await flushPromises();
    await select("exclusions_page.kinds.dashboard");
    await select("Shed");

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/add",
      kind: "dashboard",
      thing_id: "dashboard-shed",
    });
    await vi.waitFor(() =>
      expect(document.querySelector("[data-keep-out]")).toBeNull(),
    );
    expect(
      wrapper.find('[data-thing="dashboard-shed"] [data-name]').text(),
    ).toBe("Shed");
  });

  it("opens once it knows what the house has now", async () => {
    const { hass, state: ha, holdDashboards } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // Made after the page asked. The dialog asks again, and waits for it:
    // a kind opened before the answer would keep what it had.
    ha.dashboards = [{ url_path: "dashboard-new", title: "Brand new" }];
    const release = holdDashboards();
    await wrapper.find("[data-keep-out-open]").trigger("click");
    await flushPromises();
    expect(document.querySelector("[data-keep-out]")).toBeNull();

    release();
    await flushPromises();
    await select("exclusions_page.kinds.dashboard");

    expect(document.body.textContent).toContain("Brand new");
  });

  it("takes one pick at a time", async () => {
    const { hass, state: ha, callWS, holdChanges } = homeAssistant();
    ha.dashboards = [{ url_path: "dashboard-shed", title: "Shed" }];
    const { wrapper } = await mountPanel(hass, "/settings");
    await wrapper.find("[data-keep-out-open]").trigger("click");
    await flushPromises();
    await select("exclusions_page.kinds.dashboard");

    const release = holdChanges();
    await select("Shed");
    await select("Shed");
    release();
    await flushPromises();

    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/exclusions/add",
      ),
    ).toHaveLength(1);
  });

  it("keeps its place while the house keeps changing", async () => {
    const { hass } = homeAssistant();
    const { wrapper, hassRef } = await mountPanel(hass, "/settings");
    await wrapper.find("[data-keep-out-open]").trigger("click");
    await flushPromises();

    const highlighted = () =>
      document.querySelector('[role="option"][data-highlighted]')?.textContent;
    const input = document.querySelector(
      "[data-keep-out] input",
    ) as HTMLInputElement;
    input.focus();
    await flushPromises();
    const first = highlighted();
    for (let step = 0; step < 2; step++) {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    }
    await flushPromises();
    const before = highlighted();
    expect(before).not.toBe(first);

    // A sensor that changes every second hands the panel a new `hass`
    // every second. Nuxt UI jumps back to the first kind on new groups.
    hassRef.value = { ...hassRef.value, states: { ...hassRef.value.states } };
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flushPromises();

    expect(highlighted()).toBe(before);
  });

  it("speaks the new language when it changes while open", async () => {
    const { hass } = homeAssistant();
    const { wrapper, hassRef } = await mountPanel(hass, "/settings");
    await wrapper.find("[data-keep-out-open]").trigger("click");
    await flushPromises();

    hassRef.value = {
      ...hassRef.value,
      language: "nl",
      localize: (key: string) => `nl:${key}`,
    };
    await flushPromises();

    expect(document.querySelector("[data-keep-out]")?.textContent).toContain(
      "nl:component.spook.config_panel.exclusions_page.kinds.dashboard",
    );
  });

  it("makes the label again, and goes back to showing it", async () => {
    const { hass, state: ha, callWS } = homeAssistant();
    ha.exclusions.label_id = null;
    ha.labels = [];
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper.find("[data-make-label]").trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/make_label",
    });
    expect(wrapper.find("[data-gone]").exists()).toBe(false);
    expect(wrapper.find("[data-label]").text()).toBe("Excluded from Spook");
  });

  it("asks again when the tab is looked at again", async () => {
    vi.useFakeTimers();
    const { hass, state: ha } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings");

    // Put on the list in another tab: no event says so.
    ha.exclusions.excluded = listed({ dashboards: ["shed"] });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();

    expect(wrapper.find('[data-thing="shed"]').exists()).toBe(true);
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
      wrapper.find('[data-rule="reached"] [data-not-skippable]').exists(),
    ).toBe(false);
    expect(
      wrapper.find('[data-rule="not_reached"] [data-not-skippable]').exists(),
    ).toBe(true);
  });

  it("says what the label kept out of the last look, when anything", async () => {
    const look = {
      finished: "2026-11-29T12:00:00+00:00",
      outcome: "fine" as const,
      detail: null,
    };
    const { hass } = homeAssistant(
      [],
      [
        rule({ rule_id: "counted", last_look: { ...look, left_out: 3 } }),
        rule({ rule_id: "none", last_look: { ...look, left_out: 0 } }),
      ],
    );

    const { wrapper } = await mountPanel(hass, "/rules");

    expect(
      wrapper.find('[data-rule="counted"] [data-left-out]').text(),
    ).toContain('exclusions_page.left_out {"count":3}');
    expect(wrapper.find('[data-rule="none"] [data-left-out]').exists()).toBe(
      false,
    );
  });
});

describe("how far a kind reaches", () => {
  const rules = () => [
    rule({ rule_id: "automations" }),
    rule({ rule_id: "areas", excluded_by: ["area", "floor"] }),
    rule({ rule_id: "dashboards", excluded_by: ["dashboard"] }),
    rule({ rule_id: "energy", excludable: false, excluded_by: [] }),
  ];

  it("counts the rules each kind keeps things out of", () => {
    expect(reachOf(rules())).toMatchObject({
      floor: 2,
      area: 2,
      device: 1,
      entity: 1,
      dashboard: 1,
      blueprint: 0,
    });
  });

  it("says it on the card of each kind on the list", async () => {
    const { hass, state: ha } = homeAssistant([], rules());
    ha.exclusions.excluded = listed({ dashboards: ["lovelace"] });

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(
      wrapper.find('[data-kind="dashboard"] [data-reach]').text(),
    ).toContain('"count":1');
  });

  it("says it in the dialog, for every kind with something left", async () => {
    const { hass, state: ha } = homeAssistant([], rules());
    ha.floors = [{ floor_id: "upstairs", name: "Upstairs" }];
    const { wrapper } = await mountPanel(hass, "/settings");

    await wrapper.find("[data-keep-out-open]").trigger("click");
    await flushPromises();

    expect(document.body.textContent).toContain(
      'exclusions_page.keep_out.reaches {"count":2}',
    );

    // Picked from, which closes it, so nothing of it is left to draw once
    // the test is over.
    await select("exclusions_page.kinds.floor");
    await select("Upstairs");
    await vi.waitFor(() =>
      expect(document.querySelector("[data-keep-out]")).toBeNull(),
    );
  });

  it("leaves the counts out while Spook cannot say", async () => {
    const { hass, state: ha, callWS } = homeAssistant([], rules());
    ha.exclusions.excluded = listed({ dashboards: ["lovelace"] });
    const listRules = callWS.getMockImplementation()!;
    callWS.mockImplementation(async (message) => {
      if (message.type === "spook/rules/list") {
        throw { code: "not_set_up", message: "Not yet" };
      }
      return listRules(message);
    });

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(wrapper.find('[data-kind="dashboard"]').exists()).toBe(true);
    expect(wrapper.find('[data-kind="dashboard"] [data-reach]').exists()).toBe(
      false,
    );
  });
});

describe("what can be skipped for a check, on the rules page", () => {
  it("names the kinds, the entity by what it is", async () => {
    const { hass } = homeAssistant(
      [],
      [
        rule({ rule_id: "automations" }),
        rule({
          rule_id: "templates",
          domain: "template",
          excluded_by: ["entity", "config_entry"],
        }),
        rule({ rule_id: "energy", excludable: false, excluded_by: [] }),
      ],
    );

    const { wrapper } = await mountPanel(hass, "/rules");

    const skippable = (ruleId: string) =>
      wrapper.find(`[data-rule="${ruleId}"] [data-skippable]`);
    expect(skippable("automations").text()).toContain(
      "entity_names.automation>, <component.spook.config_panel.exclusions_page.kind_names.device>",
    );
    expect(skippable("templates").text()).toContain("kind_names.entity>");
    expect(skippable("templates").text()).toContain("kind_names.config_entry>");
    expect(skippable("energy").exists()).toBe(false);
    expect(
      wrapper.find('[data-rule="energy"] [data-not-skippable]').exists(),
    ).toBe(true);
  });
});
