import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/batteries-badge";
import { SILENT_AFTER } from "../src/elements/batteries/batteries";
import { register } from "../src/registration";
import {
  batteriesHass,
  entity,
  level,
  lowSensor,
  withStates,
} from "./batteries-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-batteries-badge";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
): Promise<BadgeElement> => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const badge = (element: BadgeElement) =>
  element.shadowRoot!.querySelector<HTMLElement>(".badge")!;

beforeAll(async () => {
  register(definition);

  // Loaded once up front: the list opens after an `import()` of it.
  await import("../src/elements/common/list-dialog-view");

  // Not in happy-dom: opening is all the badge asks of it.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("in the badge picker", () => {
  it("is listed with the tag the naming rule asks for, with a preview", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("has the threshold in its form, in the card's words", () => {
    const form = (
      customElements.get(TAG) as unknown as {
        getConfigForm(): {
          schema: { name: string }[];
          computeLabel(schema: { name: string }, localize: unknown): string;
        };
      }
    ).getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual(["threshold"]);
    expect(form.computeLabel({ name: "threshold" }, (key: string) => key)).toBe(
      "component.spook.config_panel.batteries_card.editor.threshold.name",
    );
  });

  it("refuses a threshold that is not a percentage", () => {
    const element = document.createElement(TAG) as BadgeElement;

    expect(() => element.setConfig({ type: TAG, threshold: -1 })).toThrow();
  });
});

describe("the list", () => {
  it("lists them when selected, each opening its more info", async () => {
    const { hass } = batteriesHass({
      states: [level("sensor.door", "9"), level("sensor.fine", "90")],
    });
    const element = await show(hass);
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    // A button for a screen reader too, that says it opens a dialog.
    expect(badge(element).getAttribute("role")).toBe("button");
    expect(badge(element).getAttribute("tabindex")).toBe("0");
    expect(badge(element).getAttribute("aria-haspopup")).toBe("dialog");

    badge(element).click();
    await settle(element);

    const dialog = element.shadowRoot!.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(
      [...dialog.querySelectorAll(".row")].map((row) => [
        row.querySelector(".name")!.textContent,
        row.querySelector(".state")!.textContent,
      ]),
    ).toEqual([["sensor.door", "9%"]]);

    dialog.querySelector<HTMLButtonElement>(".row")!.click();
    await settle(element);

    expect(actions.mock.calls[0][0].detail.config).toEqual({
      entity: "sensor.door",
      tap_action: { action: "more-info" },
    });
    expect(element.shadowRoot!.querySelector("dialog")).toBeNull();
  });

  it("opens with Enter, like a button", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "9")] });
    const element = await show(hass);

    badge(element).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await settle(element);

    expect(element.shadowRoot!.querySelector("dialog")!.open).toBe(true);
  });

  it("is a picture with words in a preview, which does nothing", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "9")] });
    const element = document.createElement(TAG) as BadgeElement;
    element.setConfig({ type: `custom:${TAG}` });
    element.preview = true;
    element.hass = hass;
    document.body.append(element);
    await settle(element);

    expect(badge(element).getAttribute("role")).toBe("img");
    expect(badge(element).hasAttribute("tabindex")).toBe(false);
    badge(element).click();
    await settle(element);
    expect(element.shadowRoot!.querySelector("dialog")).toBeNull();
  });
});

describe("the count", () => {
  it("counts the batteries that need attention, names and levels on hover", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-29T12:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = batteriesHass({
      states: [
        level("sensor.door", "9"),
        lowSensor("binary_sensor.lock", "on"),
        entity(
          "sensor.tag",
          "unavailable",
          { device_class: "battery" },
          new Date(Date.now() - 2 * SILENT_AFTER).toISOString(),
        ),
        level("sensor.fine", "90"),
      ],
    });
    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(badge(element).textContent).toContain("3");
    expect(badge(element).title.split("\n")).toEqual([
      '<component.spook.config_panel.batteries_badge.label {"count":3}>',
      "sensor.door: 9%",
      "binary_sensor.lock: <component.spook.config_panel.batteries_card.low>",
      'sensor.tag: <component.spook.config_panel.batteries_card.silent>. <component.spook.config_panel.batteries_card.last_heard {"time":"2 days ago"}>',
    ]);
  });

  it("is gone at zero, and back when a battery runs low", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "50")] });
    const element = await show(hass);
    expect(element.hidden).toBe(true);

    element.hass = withStates(hass, level("sensor.door", "15"));
    await settle(element);

    expect(element.hidden).toBe(false);
  });

  it("follows its own threshold", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "50")] });
    const element = await show(hass, { threshold: 50 });

    expect(element.hidden).toBe(false);
  });

  it("leaves out a home battery, also with a threshold of its own", async () => {
    const { hass } = batteriesHass({
      states: [level("sensor.home_battery", "5")],
      entities: [{ entity_id: "sensor.home_battery", device_id: "inverter" }],
      devices: [{ id: "inverter", name: "Home battery" }],
      homeBatteries: { devices: ["inverter"], entities: [] },
    });
    const element = await show(hass, { threshold: 50 });

    expect(element.hidden).toBe(true);
  });

  it("waits for Spook with a threshold of its own too", async () => {
    const { hass } = batteriesHass({ states: [level("sensor.door", "5")] });
    hass.connection.subscribeMessage = vi.fn(
      () => new Promise(() => {}),
    ) as HomeAssistant["connection"]["subscribeMessage"];
    const element = await show(hass, { threshold: 50 });

    expect(element.hidden).toBe(true);
  });

  it("goes by the level set in Spook's panel, and follows it", async () => {
    const { hass, setLowBatteryLevel } = batteriesHass({
      states: [level("sensor.door", "25")],
      lowBatteryLevel: 30,
    });
    const element = await show(hass);
    expect(element.hidden).toBe(false);

    setLowBatteryLevel(20);
    await settle(element);

    expect(element.hidden).toBe(true);
  });
});

describe("a badge that lost Spook's word", () => {
  it("no longer wakes for a battery going silent", async () => {
    // Like the card: a timer for a moment from before would fire again and
    // again once that moment passed.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const start = Date.parse("2026-11-29T12:00:00+00:00");
    vi.useFakeTimers({
      now: start,
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    const { hass, answer } = batteriesHass({
      states: [
        entity(
          "sensor.door",
          "unavailable",
          { device_class: "battery" },
          new Date(start - 1000).toISOString(),
        ),
      ],
    });
    const element = document.createElement(TAG) as BadgeElement;
    element.setConfig({ type: `custom:${TAG}` });
    element.hass = hass;
    document.body.append(element);
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;
    expect(vi.getTimerCount()).toBe(1);

    answer({ fail: { code: "unknown_error", message: "" } });
    for (const [type, callback] of vi.mocked(hass.connection.addEventListener)
      .mock.calls) {
      if (type === "ready") {
        callback();
      }
    }
    await vi.advanceTimersByTimeAsync(0);
    await element.updateComplete;

    expect(vi.getTimerCount()).toBe(0);
  });
});
