import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import cardDefinition from "../src/elements/held-automations-card";
import definition from "../src/elements/held-automations-badge";
import { register } from "../src/registration";
import { automation, heldHass } from "./held-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-held-automations-badge";
const SOON = "2026-11-29T13:30:00+00:00";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const show = async (
  hass: HomeAssistant,
  { tag = TAG, preview = false } = {},
): Promise<BadgeElement> => {
  const element = document.createElement(tag) as BadgeElement;
  element.setConfig({ type: `custom:${tag}` });
  element.preview = preview;
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const count = (element: BadgeElement) =>
  element.shadowRoot!.querySelector(".content")?.textContent?.trim();

beforeAll(async () => {
  register(definition);
  register(cardDefinition);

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

describe("the held automations badge", () => {
  it("is listed in the badge picker, with a preview", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("has a form with nothing in it, so the editor does not call it unsupported", () => {
    const badge = customElements.get(TAG) as unknown as {
      getConfigForm(): { schema: unknown[] };
    };

    expect(badge.getConfigForm()).toEqual({ schema: [] });
  });

  it("counts the automations on hold, and is gone at zero", async () => {
    const { hass, hold } = heldHass([
      automation("automation.alarm", "off", "Alarm"),
      automation("automation.porch", "on", "Porch"),
    ]);
    const element = await show(hass);
    expect(element.hidden).toBe(true);

    hold({
      "automation.alarm": { state: "off", until: SOON },
      "automation.porch": { state: "on", until: SOON },
    });
    await settle(element);

    expect(count(element)).toBe("2");
    expect(element.hidden).toBe(false);
    const badge = element.shadowRoot!.querySelector(".badge")!;
    // Read out with the names, not just the count.
    expect(badge.getAttribute("aria-label")).toMatch(
      /^<component\.spook\.config_panel\.held_automations_badge\.label \{"count":2\}>\. Alarm: .*\. Porch: /,
    );
    expect(badge.getAttribute("title")).toContain("Alarm: ");

    hold({});
    await settle(element);
    expect(element.hidden).toBe(true);
  });

  it("lists them when selected, each opening its more info", async () => {
    const { hass, hold } = heldHass([
      automation("automation.alarm", "off", "Alarm"),
    ]);
    const element = await show(hass);
    hold({ "automation.alarm": { state: "off", until: SOON } });
    await settle(element);
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    const badge = element.shadowRoot!.querySelector<HTMLElement>(".badge")!;
    expect(badge.getAttribute("role")).toBe("button");
    badge.click();
    await settle(element);

    const dialog = element.shadowRoot!.querySelector("dialog")!;
    expect(dialog.querySelector(".row .name")!.textContent).toBe("Alarm");
    dialog.querySelector<HTMLButtonElement>(".row")!.click();
    await settle(element);

    expect(actions.mock.calls[0][0].detail.config).toEqual({
      entity: "automation.alarm",
      tap_action: { action: "more-info" },
    });
    // Ending a hold stays the card's: the list only opens.
    expect(element.shadowRoot!.querySelector("dialog")).toBeNull();
  });

  it("has nothing to press when the holds could not be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = heldHass([], {
      refuse: { code: "unauthorized", message: "No" },
    });
    const element = await show(hass);

    expect(
      element.shadowRoot!.querySelector(".badge")!.getAttribute("role"),
    ).toBe("img");
    vi.restoreAllMocks();
  });

  it("stays with a question mark when the holds could not be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { hass } = heldHass([], {
      refuse: { code: "unauthorized", message: "No" },
    });
    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(count(element)).toBe("?");
    vi.restoreAllMocks();
  });

  it("shares one subscription with the card on the same page", async () => {
    const { hass } = heldHass();
    await show(hass);
    await show(hass, { tag: "spook-held-automations-card" });
    await show(hass);

    expect(hass.connection.subscribeMessage).toHaveBeenCalledOnce();
  });
});
