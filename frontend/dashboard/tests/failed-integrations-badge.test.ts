import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import definition from "../src/elements/failed-integrations-badge";
import { register } from "../src/registration";
import { failed, failedHass } from "./failed-hass";
import { settle } from "./repairs-hass";

const TAG = "spook-failed-integrations-badge";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

const show = async (hass: HomeAssistant): Promise<BadgeElement> => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({ type: `custom:${TAG}` });
  element.hass = hass;
  document.body.append(element);
  await settle(element);
  return element;
};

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
});

describe("the failed integrations badge", () => {
  it("is listed in the badge picker", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("is not there before Spook said anything, or with nothing in trouble", async () => {
    const { hass, report } = failedHass();
    const element = await show(hass);
    expect(element.hidden).toBe(true);

    report([]);
    await settle(element);

    expect(element.hidden).toBe(true);
  });

  it("counts the entries in trouble, and names them on hover", async () => {
    const { hass, report } = failedHass({
      strings: { "component.hue.title": "Philips Hue" },
    });
    const element = await show(hass);

    report([
      failed({ entry_id: "1" }),
      failed({
        entry_id: "2",
        domain: "shelly",
        title: "Porch",
        only_entry: false,
      }),
    ]);
    await settle(element);

    const badge = element.shadowRoot!.querySelector(".badge")!;
    expect(element.hidden).toBe(false);
    expect(badge.querySelector(".content")!.textContent).toBe("2");
    expect(badge.getAttribute("title")).toBe(
      [
        '<component.spook.config_panel.failed_integrations_badge.label {"count":2}>',
        "Philips Hue",
        "shelly: Porch",
      ].join("\n"),
    );
  });

  it("lists them when selected, each opening its integration", async () => {
    const { hass, report } = failedHass({
      strings: { "component.hue.title": "Philips Hue" },
    });
    const element = await show(hass);
    report([failed({ entry_id: "1" })]);
    await settle(element);
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    const badge = element.shadowRoot!.querySelector<HTMLElement>(".badge")!;
    expect(badge.getAttribute("role")).toBe("button");
    badge.click();
    await settle(element);

    const dialog = element.shadowRoot!.querySelector("dialog")!;
    expect(dialog.querySelector(".row .name")!.textContent).toBe("Philips Hue");
    dialog.querySelector<HTMLButtonElement>("button.row")!.click();
    await settle(element);

    expect(actions.mock.calls[0][0].detail.config.tap_action).toEqual(
      expect.objectContaining({ action: "navigate" }),
    );
    expect(element.shadowRoot!.querySelector("dialog")).toBeNull();
  });
});
