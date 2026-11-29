import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/repairs-badge";
import { register } from "../src/registration";
import { issue, repairsHass, settle } from "./repairs-hass";

const TAG = "spook-repairs-badge";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const show = async (
  hass: HomeAssistant,
  config: Record<string, unknown> = {},
  { preview = false } = {},
): Promise<BadgeElement> => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.preview = preview;
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

const count = (element: BadgeElement) =>
  element.shadowRoot!.querySelector(".content")?.textContent?.trim();

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the repairs badge", () => {
  it("is listed in the badge picker with the tag the naming rule asks for", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("counts the open issues, and says what it counts", async () => {
    const { hass } = repairsHass([
      issue({ issue_id: "a" }),
      issue({ issue_id: "b", domain: "hue" }),
      issue({ issue_id: "c", ignored: true }),
    ]);

    const element = await show(hass);

    expect(count(element)).toBe("2");
    expect(
      element.shadowRoot!.querySelector(".badge")!.getAttribute("aria-label"),
    ).toBe('<component.spook.config_panel.repairs_badge.label {"count":2}>');
  });

  it("counts only Spook's, when asked", async () => {
    const { hass } = repairsHass([
      issue({ issue_id: "a" }),
      issue({ issue_id: "b", domain: "hue" }),
    ]);

    const element = await show(hass, { issues: "spook" });

    expect(count(element)).toBe("1");
  });

  it("takes the colour of the worst one", async () => {
    const { hass } = repairsHass([
      issue({ issue_id: "a" }),
      issue({ issue_id: "b", severity: "critical" }),
    ]);

    const element = await show(hass);

    expect(
      element
        .shadowRoot!.querySelector(".badge")!
        .classList.contains("critical"),
    ).toBe(true);
  });

  it("is gone at zero, and comes back with the first issue", async () => {
    const { hass, registry, changed } = repairsHass();
    const element = await show(hass);
    expect(element.hidden).toBe(true);

    registry.issues.push(issue());
    changed();
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(count(element)).toBe("1");
  });

  it("shows at zero while the dashboard is edited", async () => {
    const { hass } = repairsHass();

    const element = await show(hass, {}, { preview: true });

    expect(element.hidden).toBe(false);
    expect(count(element)).toBe("0");
  });

  it("opens Repairs in Settings, for an administrator", async () => {
    const { hass } = repairsHass([issue()]);
    const element = await show(hass);

    const link = element.shadowRoot!.querySelector("a.badge");

    expect(link?.getAttribute("href")).toBe("/config/repairs");
  });

  it("is only a count for somebody else", async () => {
    const { hass } = repairsHass([issue()], { isAdmin: false });

    const element = await show(hass);

    expect(element.shadowRoot!.querySelector("a")).toBeNull();
    expect(count(element)).toBe("1");
  });

  it("shares one subscription with every other card and badge", async () => {
    const { hass } = repairsHass([issue()]);

    await show(hass);
    await show(hass, { issues: "spook" });

    expect(hass.connection.subscribeEvents).toHaveBeenCalledOnce();
  });

  it("stays, and says so, when the repairs cannot be read", async () => {
    const { hass, callWS } = repairsHass();
    callWS.mockRejectedValue({ code: "unknown_error", message: "Nope" });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const element = await show(hass);

    expect(element.hidden).toBe(false);
    expect(count(element)).toBe("?");
    expect(
      element.shadowRoot!.querySelector(".badge")!.getAttribute("aria-label"),
    ).toBe("<component.spook.config_panel.repairs_card.failed>");
    vi.restoreAllMocks();
  });

  it("does not pass an old count off as current after a failed read", async () => {
    const { hass, callWS, changed } = repairsHass([issue()]);
    const element = await show(hass);
    expect(count(element)).toBe("1");
    vi.spyOn(console, "error").mockImplementation(() => {});

    callWS.mockRejectedValue({ code: "unknown_error", message: "Nope" });
    changed();
    await settle(element);

    expect(count(element)).toBe("?");
    vi.restoreAllMocks();
  });

  it("is no link as a preview, so a keyboard cannot follow it", async () => {
    const { hass } = repairsHass([issue()]);

    const element = await show(hass, {}, { preview: true });

    expect(element.shadowRoot!.querySelector("a")).toBeNull();
  });
});
