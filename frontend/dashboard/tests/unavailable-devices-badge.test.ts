import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/unavailable-devices-badge";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";
import { NOW, event, gone, member, unavailableHass } from "./unavailable-hass";

const TAG = "spook-unavailable-devices-badge";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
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
  element.shadowRoot!.querySelector(".badge")!;

const devices = [
  { id: "lamp", name: "Desk lamp" },
  { id: "bridge", name: "Garden bridge" },
];

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("in the badge picker", () => {
  it("is listed with the tag the naming rule asks for", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("has the card's option for how long, and refuses less than a minute", () => {
    const form = (
      customElements.get(TAG) as unknown as {
        getConfigForm(): { schema: { name: string }[] };
      }
    ).getConfigForm();
    expect(form.schema.map((field) => field.name)).toEqual(["unavailable_for"]);

    const element = document.createElement(TAG) as BadgeElement;
    expect(() =>
      element.setConfig({ type: TAG, unavailable_for: "00:00:30" }),
    ).toThrow();
  });
});

describe("the count", () => {
  it("counts the rows of the card, a hub with what is behind it once", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(
      event({
        devices: [
          gone("lamp", 30),
          gone("bridge", 48, {
            behind: [member("one", 50), member("two", 50)],
          }),
        ],
      }),
    );
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(badge(element).querySelector(".content")!.textContent).toBe("2");
    const title = badge(element).getAttribute("title")!;
    expect(title).toContain("Garden bridge: ");
    expect(title).toContain("Desk lamp: ");
  });

  it("is gone at zero, and while Home Assistant starts", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("lamp", 2)] }));
    await settle(element);
    expect(element.hidden).toBe(true);

    send(event({ settled: false, devices: [gone("lamp", 30)] }));
    await settle(element);
    expect(element.hidden).toBe(true);
  });
});
