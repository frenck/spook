import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/unavailable-devices-card";
import { RETRY_AFTER } from "../src/elements/unavailable-devices/subscription";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";
import { NOW, event, gone, member, unavailableHass } from "./unavailable-hass";

const TAG = "spook-unavailable-devices-card";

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
      schema: { name: string; selector: Record<string, unknown> }[];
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

const devices = [
  { id: "lamp", name: "Desk lamp", area_id: "office" },
  { id: "tree", name: "Christmas tree" },
  { id: "bridge", name: "Garden bridge" },
];
const areas = [{ area_id: "office", name: "Office" }];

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
    expect(elementClass().getStubConfig()).toEqual({ max_devices: 5 });
  });

  it("has a form, with the option names of the other Spook cards", () => {
    const form = elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "title",
      "unavailable_for",
      "max_devices",
      "show_empty",
    ]);
    expect(form.schema[1].selector).toEqual({ duration: {} });
    expect(
      form.computeLabel({ name: "unavailable_for" }, (key: string) => key),
    ).toBe(
      "component.spook.config_panel.unavailable_devices_card.editor.unavailable_for.name",
    );
  });

  it("refuses less than a minute, and a bad maximum", () => {
    const element = document.createElement(TAG) as CardElement;

    expect(() =>
      element.setConfig({ type: TAG, unavailable_for: { seconds: 10 } }),
    ).toThrow();
    expect(() => element.setConfig({ type: TAG, max_devices: 0 })).toThrow();
    expect(() =>
      element.setConfig({
        type: TAG,
        unavailable_for: { hours: 1 },
        max_devices: 3,
      }),
    ).not.toThrow();
  });

  it("takes the whole width of a section, as high as the list is", async () => {
    const element = await show(unavailableHass().hass);

    expect(element.getGridOptions()).toEqual({
      columns: 12,
      rows: "auto",
      min_columns: 6,
    });
  });
});

describe("with devices that dropped off", () => {
  it("lists them, longest gone first, with integration and area", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices, areas });
    const element = await show(hass);
    send(event({ devices: [gone("tree", 30), gone("lamp", 72)] }));
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(names(element)).toEqual(["Desk lamp", "Christmas tree"]);
    expect(text(element, ".details")).toEqual(["MQTT · Office", "MQTT"]);
    expect(text(element, ".gone")[0]).toContain(
      "unavailable_devices_card.gone",
    );
  });

  it("waits a day before a device is a row, unless told otherwise", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("lamp", 2)] }));
    await settle(element);

    expect(names(element)).toEqual([]);
    expect(element.hidden).toBe(true);

    const sooner = await show(hass, { unavailable_for: { hours: 1 } });
    expect(names(sooner)).toEqual(["Desk lamp"]);
  });

  it("shows at most this many, and how many more", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass, { max_devices: 1 });
    send(
      event({
        devices: [gone("lamp", 72), gone("tree", 30), gone("bridge", 25)],
      }),
    );
    await settle(element);

    expect(names(element)).toEqual(["Desk lamp"]);
    expect(text(element, ".more")).toEqual([
      '<component.spook.config_panel.unavailable_devices_card.more {"count":2}>',
    ]);
  });

  it("says a hub went with what is behind it, and a whole integration", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(
      event({
        devices: [
          gone("bridge", 30, {
            behind: [member("one", 50), member("two", 50)],
          }),
        ],
        integrations: [
          {
            config_entry_id: "entry",
            domain: "mqtt",
            since: new Date(NOW - 26 * 3_600_000).toISOString(),
            devices: [member("a", 30), member("b", 30)],
          },
        ],
      }),
    );
    await settle(element);

    expect(names(element)).toEqual(["Garden bridge", "MQTT"]);
    expect(text(element, ".details")).toEqual([
      'MQTT · <component.spook.config_panel.unavailable_devices_card.behind {"count":2}>',
      '<component.spook.config_panel.unavailable_devices_card.whole_integration {"count":2}>',
    ]);
  });
});

describe("off on purpose", () => {
  it("tells an administrator the label, by its name in this home", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("tree", 30)] }));
    await settle(element);

    expect(text(element, ".hint")).toEqual([
      '<component.spook.config_panel.unavailable_devices_card.off_on_purpose {"label":"Excluded from Spook"}>',
    ]);
  });

  it("opens the device for an administrator, where the label goes on", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("tree", 30)] }));
    await settle(element);
    const actions: unknown[] = [];
    element.addEventListener("hass-action", (fired) =>
      actions.push((fired as CustomEvent).detail),
    );

    const link = element.shadowRoot!.querySelector("a.device")!;
    expect(link.getAttribute("href")).toBe("/config/devices/device/tree");
    (link as HTMLElement).click();

    expect(actions).toEqual([
      {
        action: "tap",
        config: {
          tap_action: {
            action: "navigate",
            navigation_path: "/config/devices/device/tree",
          },
        },
      },
    ]);
  });

  it("gives a user without admin rights the list, nothing to press, no label", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices, admin: false });
    const element = await show(hass);
    send(event({ devices: [gone("tree", 30)] }));
    await settle(element);

    expect(names(element)).toEqual(["Christmas tree"]);
    expect(element.shadowRoot!.querySelector("a")).toBeNull();
    expect(text(element, ".hint")).toEqual([]);
  });
});

describe("nothing to show", () => {
  it("is not there at all, unless asked to stay", async () => {
    const { hass, send } = unavailableHass();
    const element = await show(hass);
    send(event());
    await settle(element);

    expect(element.hidden).toBe(true);

    const staying = await show(hass, { show_empty: true });
    send(event());
    await settle(staying);
    expect(staying.hidden).toBe(false);
    expect(text(staying, ".empty p")).toEqual([
      "<component.spook.config_panel.unavailable_devices_card.empty>",
    ]);
  });

  it("shows nothing while Home Assistant starts, not even the ghost", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass, { show_empty: true });
    send(event({ settled: false, devices: [gone("lamp", 72)] }));
    await settle(element);

    expect(element.hidden).toBe(true);
    expect(names(element)).toEqual([]);
  });

  it("waits for Spook while it is away, and asks again", async () => {
    vi.useFakeTimers({ now: NOW });
    const { hass, unload, send } = unavailableHass({ devices });
    const element = document.createElement(TAG) as CardElement;
    element.setConfig({ type: TAG, unavailable_for: { hours: 1 } });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    send(event({ devices: [gone("lamp", 72)] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(names(element)).toEqual(["Desk lamp"]);

    unload();
    await vi.advanceTimersByTimeAsync(0);
    expect(element.hidden).toBe(true);
    expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    expect(hass.connection.subscribeMessage).toHaveBeenCalledTimes(2);
  });

  it("sets no timer to wake once it left the page", async () => {
    vi.useFakeTimers({ now: NOW });
    const { hass, send } = unavailableHass({ devices });
    const element = document.createElement(TAG) as CardElement;
    const wakeTimer = () =>
      (element as unknown as { _wakeTimer?: unknown })._wakeTimer;
    element.setConfig({ type: TAG });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    send(event({ devices: [gone("lamp", 2)] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(wakeTimer()).toBeDefined();

    element.remove();
    expect(wakeTimer()).toBeUndefined();

    // Something that resolves later, like the ghost, still updates it.
    element.hass = { ...hass, devices: { ...hass.devices } };
    await vi.advanceTimersByTimeAsync(0);
    expect(wakeTimer()).toBeUndefined();
  });

  it("looks again when it is back on the page", async () => {
    vi.useFakeTimers({ now: NOW });
    const { hass, send } = unavailableHass({ devices });
    const element = document.createElement(TAG) as CardElement;
    element.setConfig({ type: TAG, unavailable_for: { hours: 3 } });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    send(event({ devices: [gone("lamp", 2)] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(names(element)).toEqual([]);

    element.remove();
    vi.setSystemTime(NOW + 2 * 3_600_000);
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);

    expect(names(element)).toEqual(["Desk lamp"]);
  });

  it("says so when Home Assistant refuses", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = unavailableHass({
      refuse: { code: "unauthorized", message: "no" },
    });
    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(text(element, ".failed")).toEqual([
      "<component.spook.config_panel.unavailable_devices_card.failed>",
    ]);
    error.mockRestore();
  });
});

describe("another language", () => {
  it("loads the names of the integrations again, without waiting for Spook", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("lamp", 30)] }));
    await settle(element);
    const load = vi.mocked(hass.loadBackendTranslation);
    load.mockClear();

    element.hass = { ...hass, language: "nl" };
    await settle(element);

    expect(load).toHaveBeenCalledWith("title", ["mqtt"]);
  });
});

describe("a state change in the house", () => {
  it("is no reason to draw", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("tree", 30)] }));
    await settle(element);
    const render = vi.spyOn(
      element as unknown as { render(): unknown },
      "render",
    );

    element.hass = { ...hass, states: { ...hass.states } };
    await settle(element);
    expect(render).not.toHaveBeenCalled();

    element.hass = {
      ...hass,
      devices: { ...hass.devices, tree: { id: "tree", name: "Tree" } },
    };
    await settle(element);
    expect(names(element)).toEqual(["Tree"]);
  });
});
