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

beforeAll(() => {
  register(definition);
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
