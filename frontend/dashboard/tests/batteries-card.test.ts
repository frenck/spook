import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/batteries-card";
import { RETRY_AFTER } from "../src/elements/batteries/label";
import { register } from "../src/registration";
import {
  LABEL,
  batteriesHass,
  entity,
  level,
  withStates,
} from "./batteries-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-batteries-card";

type CardElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  getGridOptions(): Record<string, unknown>;
  updateComplete: Promise<boolean>;
};

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(): Record<string, unknown>;
    getConfigForm(): {
      schema: { name: string }[];
      computeLabel(schema: { name: string }, localize: unknown): string;
    };
  };

const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
): Promise<CardElement> => {
  const element = document.createElement(TAG) as CardElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const text = (element: CardElement, selector: string) =>
  [...element.shadowRoot!.querySelectorAll(selector)].map((node) =>
    node.textContent?.trim(),
  );

const names = (element: CardElement) => text(element, ".name");

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("in the card picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customCards).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("starts with five at most", () => {
    expect(elementClass().getStubConfig()).toEqual({ max_batteries: 5 });
  });

  it("has a form, with the option names of the other Spook cards", () => {
    const form = elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "title",
      "threshold",
      "max_batteries",
      "show_empty",
    ]);
    expect(form.computeLabel({ name: "threshold" }, (key: string) => key)).toBe(
      "component.spook.config_panel.batteries_card.editor.threshold.name",
    );
  });

  it("refuses a threshold that is not a percentage, and a bad maximum", () => {
    const element = document.createElement(TAG) as CardElement;

    expect(() => element.setConfig({ type: TAG, threshold: 0 })).toThrow();
    expect(() => element.setConfig({ type: TAG, threshold: 101 })).toThrow();
    expect(() => element.setConfig({ type: TAG, threshold: "20" })).toThrow();
    expect(() => element.setConfig({ type: TAG, max_batteries: 0 })).toThrow();
    expect(() =>
      element.setConfig({ type: TAG, threshold: 35, max_batteries: 3 }),
    ).not.toThrow();
  });

  it("takes the whole width of a section, as high as the list is", async () => {
    const element = await show(batteriesHass().hass);

    expect(element.getGridOptions()).toEqual({
      columns: 12,
      rows: "auto",
      min_columns: 6,
    });
  });
});

describe("with low batteries", () => {
  it("lists them, lowest first, with the level", async () => {
    const { hass } = batteriesHass({
      states: [level("sensor.door", "18"), level("sensor.remote", "4")],
      entities: [
        { entity_id: "sensor.door", device_id: "door" },
        { entity_id: "sensor.remote", device_id: "remote", area_id: "hall" },
      ],
      devices: [
        { id: "door", name: "Back door" },
        { id: "remote", name: "Remote" },
      ],
      areas: [{ area_id: "hall", name: "Hall" }],
    });
    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(names(element)).toEqual(["Remote", "Back door"]);
    expect(text(element, ".level")).toEqual(["4%", "18%"]);
    expect(text(element, ".details")).toEqual(["Hall"]);
  });

  it("leaves out a home battery, until the energy dashboard lets go of it", async () => {
    const { hass, setHomeBatteries } = batteriesHass({
      states: [level("sensor.home_battery", "5"), level("sensor.remote", "5")],
      entities: [
        { entity_id: "sensor.home_battery", device_id: "inverter" },
        { entity_id: "sensor.remote", device_id: "remote" },
      ],
      devices: [
        { id: "inverter", name: "Home battery" },
        { id: "remote", name: "Remote" },
      ],
      homeBatteries: { devices: ["inverter"], entities: [] },
    });
    const element = await show(hass);

    expect(names(element)).toEqual(["Remote"]);

    setHomeBatteries({ devices: [], entities: [] });
    await settle(element);

    expect(names(element)).toEqual(["Home battery", "Remote"]);
  });

  it("says when a silent battery was last heard, under its name", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-29T12:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = batteriesHass({
      states: [
        entity(
          "sensor.mailbox",
          "unavailable",
          { device_class: "battery" },
          "2026-11-27T12:00:00+00:00",
        ),
      ],
    });
    const element = await show(hass);

    expect(text(element, ".level")).toEqual([
      "<component.spook.config_panel.batteries_card.silent>",
    ]);
    expect(text(element, ".details")).toEqual([
      '<component.spook.config_panel.batteries_card.last_heard {"time":"2 days ago"}>',
    ]);
  });

  it("leaves the area out when the name says it already", async () => {
    const { hass } = batteriesHass({
      states: [level("sensor.hall", "4")],
      entities: [{ entity_id: "sensor.hall", device_id: "hall" }],
      devices: [{ id: "hall", name: "Hall motion", area_id: "hall" }],
      areas: [{ area_id: "hall", name: "Hall" }],
    });
    const element = await show(hass);

    expect(text(element, ".details")).toEqual([]);
  });

  it("follows its own threshold", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "35")] });

    expect(names(await show(hass))).toEqual([]);
    expect(names(await show(hass, { threshold: 40 }))).toEqual(["sensor.door"]);
  });

  it("shows at most so many, and says how many more", async () => {
    const { hass } = batteriesHass({
      states: ["1", "2", "3", "4", "5", "6"].map((value) =>
        level(`sensor.battery_${value}`, value),
      ),
    });
    const element = await show(hass, { max_batteries: 2 });

    expect(names(element)).toEqual(["sensor.battery_1", "sensor.battery_2"]);
    expect(text(element, ".more")).toEqual([
      '<component.spook.config_panel.batteries_card.more {"count":4}>',
    ]);
  });

  it("opens more info of the level when a row is selected", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "5")] });
    const element = await show(hass);
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (event) =>
      actions.push((event as CustomEvent).detail),
    );

    element.shadowRoot!.querySelector<HTMLButtonElement>(".battery")!.click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: { entity: "sensor.door", tap_action: { action: "more-info" } },
      },
    ]);
  });
});

describe("Spook's label", () => {
  const home = {
    states: [level("sensor.door", "5"), level("sensor.shed", "5")],
    entities: [
      { entity_id: "sensor.door" },
      { entity_id: "sensor.shed", labels: [LABEL] },
    ],
  };

  it("asks Spook which label is its own, and leaves out what carries it", async () => {
    const { hass } = batteriesHass(home);
    const element = await show(hass);

    expect(hass.callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/label",
    });
    expect(names(element)).toEqual(["sensor.door"]);
  });

  it("shows nothing before Spook answered, so no row flashes up", async () => {
    const { hass } = batteriesHass(home);
    hass.callWS = vi.fn(() => new Promise(() => {})) as HomeAssistant["callWS"];
    const element = await show(hass);

    expect(element.hidden).toBe(true);
    expect(names(element)).toEqual([]);
  });

  it("asks again later while Spook is not loaded", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { hass, answer } = batteriesHass({
      ...home,
      label: { fail: { code: "not_loaded", message: "" } },
    });
    const element = document.createElement(TAG) as CardElement;
    element.setConfig({ type: `custom:${TAG}` });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;
    expect(element.hidden).toBe(true);

    answer(LABEL);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await element.updateComplete;

    expect(names(element)).toEqual(["sensor.door"]);
  });

  it("shows every battery when Spook cannot tell at all", async () => {
    // A battery too many beats an empty one hidden.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = batteriesHass({
      ...home,
      label: { fail: { code: "unauthorized", message: "" } },
    });
    const element = await show(hass);

    expect(names(element).sort()).toEqual(["sensor.door", "sensor.shed"]);
  });

  it("asks again when a label comes or goes", async () => {
    const { hass, answer, labelChanged } = batteriesHass(home);
    const element = await show(hass);
    expect(names(element)).toEqual(["sensor.door"]);

    // Somebody removed Spook's label: nothing is left out any more.
    answer(null);
    labelChanged();
    await settle(element);

    expect(names(element).sort()).toEqual(["sensor.door", "sensor.shed"]);
  });
});

describe("Spook's low battery level", () => {
  const home = { states: [level("sensor.door", "25")] };

  it("goes by the level set in Spook's panel, without a threshold of its own", async () => {
    const { hass } = batteriesHass({ ...home, lowBatteryLevel: 30 });

    expect(names(await show(hass))).toEqual(["sensor.door"]);
  });

  it("goes by its own threshold over Spook's level", async () => {
    const { hass } = batteriesHass({ ...home, lowBatteryLevel: 30 });

    expect(names(await show(hass, { threshold: 20 }))).toEqual([]);
  });

  it("follows the level live, set in the panel while the card shows", async () => {
    const { hass, setLowBatteryLevel } = batteriesHass(home);
    const element = await show(hass);
    expect(names(element)).toEqual([]);

    setLowBatteryLevel(30);
    await settle(element);

    expect(names(element)).toEqual(["sensor.door"]);
  });

  it("shows nothing before Spook said its level, so no row flashes up", async () => {
    const { hass } = batteriesHass(home);
    hass.connection.subscribeMessage = vi.fn(
      () => new Promise(() => {}),
    ) as HomeAssistant["connection"]["subscribeMessage"];
    const element = await show(hass);

    expect(element.hidden).toBe(true);
  });

  it("waits with a threshold of its own too: the home batteries come along", async () => {
    const { hass } = batteriesHass(home);
    hass.connection.subscribeMessage = vi.fn(
      () => new Promise(() => {}),
    ) as HomeAssistant["connection"]["subscribeMessage"];
    const element = await show(hass, { threshold: 30 });

    expect(element.hidden).toBe(true);
  });

  it("goes by 20 when Spook cannot tell at all", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = batteriesHass({
      states: [level("sensor.door", "20"), level("sensor.shed", "25")],
      lowBatteryLevel: { fail: { code: "unauthorized", message: "" } },
    });

    expect(names(await show(hass))).toEqual(["sensor.door"]);
  });

  it("starts following again after a reconnect", async () => {
    const { hass, settingsUnloaded, setLowBatteryLevel, followsSettings } =
      batteriesHass(home);
    const element = await show(hass);

    // The subscription is gone, like one Home Assistant could not renew.
    settingsUnloaded();
    await settle(element);
    expect(followsSettings()).toBe(false);

    for (const [type, callback] of vi.mocked(hass.connection.addEventListener)
      .mock.calls) {
      if (type === "ready") {
        callback();
      }
    }
    await settle(element);
    expect(followsSettings()).toBe(true);

    setLowBatteryLevel(30);
    await settle(element);
    expect(names(element)).toEqual(["sensor.door"]);
  });

  it("follows again once Spook is back from a reload, and keeps the level meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { hass, settingsUnloaded, setLowBatteryLevel, followsSettings } =
      batteriesHass({ ...home, lowBatteryLevel: 30 });
    const element = document.createElement(TAG) as CardElement;
    element.setConfig({ type: `custom:${TAG}` });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;
    expect(names(element)).toEqual(["sensor.door"]);

    settingsUnloaded();
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;
    expect(followsSettings()).toBe(false);
    expect(names(element)).toEqual(["sensor.door"]);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(followsSettings()).toBe(true);
    setLowBatteryLevel(20);
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;

    expect(names(element)).toEqual([]);
  });
});

describe("with every battery fine", () => {
  const fine = () => batteriesHass({ states: [level("sensor.door", "80")] });

  it("is not there at all", async () => {
    const element = await show(fine().hass);

    expect(element.hidden).toBe(true);
  });

  it("stays, and says so, when asked to", async () => {
    const element = await show(fine().hass, { show_empty: true });

    expect(element.hidden).toBe(false);
    expect(text(element, ".empty p")).toEqual([
      "<component.spook.config_panel.batteries_card.empty>",
    ]);
  });

  it("comes back by itself when a battery runs low", async () => {
    const { hass } = fine();
    const element = await show(hass);

    element.hass = withStates(hass, level("sensor.door", "12"));
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(names(element)).toEqual(["sensor.door"]);
  });
});

describe("a battery going silent", () => {
  it("turns up a day after it went unavailable, also after being put back", async () => {
    const start = Date.parse("2026-11-29T12:00:00+00:00");
    vi.useFakeTimers({
      now: start,
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    const { hass } = batteriesHass({
      states: [
        entity(
          "sensor.door",
          "unavailable",
          { device_class: "battery" },
          new Date(start - 1000).toISOString(),
        ),
      ],
    });
    const element = document.createElement(TAG) as CardElement;
    element.setConfig({ type: `custom:${TAG}` });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;
    expect(element.hidden).toBe(true);

    // Taken off the page and put back, like switching views.
    element.remove();
    document.body.append(element);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    await element.updateComplete;

    expect(names(element)).toEqual(["sensor.door"]);
  });
});

describe("a card that stays anyway", () => {
  it("still wakes when a battery goes silent", async () => {
    const start = Date.parse("2026-11-29T12:00:00+00:00");
    vi.useFakeTimers({
      now: start,
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    const { hass } = batteriesHass({
      states: [
        entity(
          "sensor.door",
          "unavailable",
          { device_class: "battery" },
          new Date(start - 1000).toISOString(),
        ),
      ],
    });
    // Spook answers only after the ghost's chunk is in, so the answer is
    // the last update the card gets.
    let answer: (value: unknown) => void = () => {};
    hass.callWS = vi.fn(
      () => new Promise((resolve) => (answer = resolve)),
    ) as HomeAssistant["callWS"];
    const element = document.createElement(TAG) as CardElement;
    element.setConfig({ type: `custom:${TAG}`, show_empty: true });
    element.hass = hass;
    document.body.append(element);
    for (let round = 0; round < 5; round++) {
      await vi.advanceTimersByTimeAsync(0);
      await element.updateComplete;
    }

    answer({ label_id: null });
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;
    expect(names(element)).toEqual([]);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    await element.updateComplete;

    expect(names(element)).toEqual(["sensor.door"]);
  });
});

describe("what it costs", () => {
  it("asks for its strings again after a load failed, battery or not", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = batteriesHass({
      states: [level("sensor.door", "5"), entity("light.kitchen", "on")],
    });
    hass.loadBackendTranslation = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(hass.localize);
    const element = await show(hass);
    expect(hass.loadBackendTranslation).toHaveBeenCalledOnce();

    element.hass = withStates(hass, entity("light.kitchen", "off"));
    await settle(element);

    expect(hass.loadBackendTranslation).toHaveBeenCalledTimes(2);
  });

  it("does not draw again for a state change that is not a battery", async () => {
    const { hass } = batteriesHass({
      states: [level("sensor.door", "5"), entity("light.kitchen", "on")],
    });
    const element = await show(hass);
    const render = vi.spyOn(
      element as unknown as { render(): unknown },
      "render",
    );

    element.hass = withStates(hass, entity("light.kitchen", "off"));
    await settle(element);
    expect(render).not.toHaveBeenCalled();

    element.hass = withStates(element.hass, level("sensor.door", "4"));
    await settle(element);
    expect(render).toHaveBeenCalledOnce();
    expect(text(element, ".level")).toEqual(["4%"]);
  });
});
