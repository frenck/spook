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

describe("the list", () => {
  it("lists them when selected, each opening its device page", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices });
    const element = await show(hass);
    send(event({ devices: [gone("lamp", 30)] }));
    await settle(element);
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    const trigger = badge(element) as HTMLElement;
    expect(trigger.getAttribute("role")).toBe("button");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    trigger.click();
    await settle(element);

    const dialog = element.shadowRoot!.querySelector("dialog")!;
    expect(dialog.querySelector(".row .name")!.textContent).toBe("Desk lamp");
    dialog.querySelector<HTMLButtonElement>("button.row")!.click();
    await settle(element);

    expect(actions.mock.calls[0][0].detail.config).toEqual({
      tap_action: {
        action: "navigate",
        navigation_path: "/config/devices/device/lamp",
      },
    });
  });

  it("only names them for somebody who cannot open Settings", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const { hass, send } = unavailableHass({ devices, admin: false });
    const element = await show(hass);
    send(event({ devices: [gone("lamp", 30)] }));
    await settle(element);

    (badge(element) as HTMLElement).click();
    await settle(element);

    const dialog = element.shadowRoot!.querySelector("dialog")!;
    expect(dialog.querySelector(".row .name")!.textContent).toBe("Desk lamp");
    expect(dialog.querySelector("button.row")).toBeNull();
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
