import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/count-badge";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";

const TAG = "spook-count-badge";
const COUNT = "sensor.living_room_lights_on";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

// What Home Assistant's own badge is handed. In a test it is a plain
// element: what matters is what it gets.
type CoreBadge = HTMLElement & { type: string; label?: string };
type CoreStateIcon = HTMLElement & { icon?: string; stateObj?: HassEntity };

interface ConfigForm {
  schema: {
    name: string;
    default?: unknown;
    selector?: Record<string, unknown>;
  }[];
  computeLabel(schema: { name: string }, localize: unknown): string | undefined;
}

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(
      hass: HomeAssistant,
      entities?: string[],
    ): Record<string, unknown>;
    getConfigForm(): Promise<ConfigForm>;
  };

const entity = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes,
  last_changed: "2026-12-03T12:00:00+00:00",
  last_updated: "2026-12-03T12:00:00+00:00",
});

const LIGHTS = {
  "light.reading_lamp": entity("light.reading_lamp", "on", {
    friendly_name: "Reading lamp",
  }),
  "light.ceiling": entity("light.ceiling", "on", { friendly_name: "Ceiling" }),
};

const count = (state: string, counted?: string[]): HassEntity =>
  entity(COUNT, state, {
    friendly_name: "Lights on",
    icon: "mdi:counter",
    ...(counted ? { entities: counted } : {}),
  });

const countHass = (stateObj: HassEntity) =>
  fakeHass({
    states: { [COUNT]: stateObj, ...LIGHTS },
    entities: {
      [COUNT]: { entity_id: COUNT, platform: "spook_count" },
      "binary_sensor.living_room_lights_on": {
        entity_id: "binary_sensor.living_room_lights_on",
        platform: "spook_count",
      },
    },
  });

const show = async (
  stateObj: HassEntity,
  config: Record<string, unknown> = {},
  { preview = false } = {},
): Promise<BadgeElement> => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({ type: `custom:${TAG}`, entity: COUNT, ...config });
  element.preview = preview;
  element.hass = countHass(stateObj);
  document.body.append(element);
  await settle(element);
  return element;
};

const badgeOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("ha-badge") as CoreBadge;
const iconOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("ha-badge ha-state-icon") as CoreStateIcon;
const textOf = (element: BadgeElement) => badgeOf(element).textContent?.trim();
const dialogOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("dialog");
const rowsOf = (element: BadgeElement) =>
  [...element.shadowRoot!.querySelectorAll(".row .name")].map((name) =>
    name.textContent?.trim(),
  );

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

describe("the count badge", () => {
  it("is listed in the badge picker, with a preview", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("shows the count, under the name of the helper, with its icon", async () => {
    const element = await show(count("2", ["light.reading_lamp"]));

    expect(element.hidden).toBe(false);
    expect(textOf(element)).toBe("2");
    expect(badgeOf(element).label).toBe("Lights on");
    expect(iconOf(element).stateObj!.entity_id).toBe(COUNT);
    expect(iconOf(element).icon).toBeUndefined();
  });

  it("takes a name and an icon of its own", async () => {
    const element = await show(count("2"), {
      name: "Lamps",
      icon: "mdi:lightbulb-group",
    });

    expect(badgeOf(element).label).toBe("Lamps");
    expect(iconOf(element).icon).toBe("mdi:lightbulb-group");
  });

  it("is gone at zero, and back when something counts", async () => {
    const changes = vi.fn();
    const element = document.createElement(TAG) as BadgeElement;
    element.addEventListener("badge-visibility-changed", changes);
    element.setConfig({ type: `custom:${TAG}`, entity: COUNT });
    element.hass = countHass(count("0", []));
    document.body.append(element);
    await settle(element);

    expect(element.hidden).toBe(true);
    expect(changes.mock.lastCall![0].detail).toEqual({ value: false });

    element.hass = countHass(count("1", ["light.ceiling"]));
    await settle(element);

    expect(element.hidden).toBe(false);
    expect(changes.mock.lastCall![0].detail).toEqual({ value: true });
  });

  it("stays at zero with show_zero", async () => {
    const element = await show(count("0", []), { show_zero: true });

    expect(element.hidden).toBe(false);
    expect(textOf(element)).toBe("0");
  });

  it("stays at zero in the editor, so it can be found", async () => {
    const element = await show(count("0", []), {}, { preview: true });

    expect(element.hidden).toBe(false);
  });

  it("is gone while Home Assistant starts, with no count yet", async () => {
    const element = await show(count("unknown"), { show_zero: true });

    expect(element.hidden).toBe(true);
  });

  it("says unavailable in Home Assistant's words", async () => {
    const element = await show(count("unavailable"));

    expect(element.hidden).toBe(false);
    expect(textOf(element)).toBe("unavailable");
  });

  it("lists what counts when selected, by name", async () => {
    const element = await show(
      count("2", ["light.reading_lamp", "light.ceiling"]),
    );
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).click();
    await settle(element);

    expect(dialogOf(element)!.open).toBe(true);
    expect(dialogOf(element)!.querySelector("h2")!.textContent).toBe(
      "Lights on",
    );
    expect(rowsOf(element)).toEqual(["Ceiling", "Reading lamp"]);
    expect(actions).not.toHaveBeenCalled();

    // Coloured by state, like a tile: a light that is on is not grey.
    const icon =
      element.shadowRoot!.querySelector<HTMLElement>(".row ha-state-icon")!;
    expect(icon.style.color).toContain("light");
  });

  it("opens the more info of one it lists, and closes the list", async () => {
    const element = await show(count("1", ["light.ceiling"]));
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);
    badgeOf(element).click();
    await settle(element);

    element.shadowRoot!.querySelector<HTMLButtonElement>(".row")!.click();
    await settle(element);

    expect(actions.mock.calls[0][0].detail).toEqual({
      config: { entity: "light.ceiling", tap_action: { action: "more-info" } },
      action: "tap",
    });
    expect(dialogOf(element)).toBeNull();
  });

  it("opens the helper's own more info from the list", async () => {
    const element = await show(count("1", ["light.ceiling"]));
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);
    badgeOf(element).click();
    await settle(element);

    element.shadowRoot!.querySelector<HTMLButtonElement>(".details")!.click();

    expect(actions.mock.calls[0][0].detail.config.entity).toBe(COUNT);
  });

  it("says so when nothing counts, kept at zero", async () => {
    const element = await show(count("0", []), { show_zero: true });

    badgeOf(element).click();
    await settle(element);

    expect(rowsOf(element)).toEqual([]);
    expect(element.shadowRoot!.querySelector(".empty")!.textContent).toContain(
      "count_badge.nothing_counts",
    );
  });

  it("closes the list when the count drops to zero", async () => {
    const element = await show(count("1", ["light.ceiling"]));
    badgeOf(element).click();
    await settle(element);

    element.hass = countHass(count("0", []));
    await settle(element);

    expect(element.hidden).toBe(true);
    expect(dialogOf(element)).toBeNull();
  });

  it("does not open after all when the count drops while it loads", async () => {
    const element = await show(count("1", ["light.ceiling"]));
    badgeOf(element).click();
    // Before the list is loaded: it was asked for, and is not wanted now.
    element.hass = countHass(count("0", []));
    await settle(element);

    expect(dialogOf(element)).toBeNull();
  });

  it("opens what a row is now, and keeps the focus on it", async () => {
    const element = await show(
      count("2", ["light.reading_lamp", "light.ceiling"]),
    );
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);
    badgeOf(element).click();
    await settle(element);
    const row = (key: string) =>
      element.shadowRoot!.querySelector<HTMLButtonElement>(
        `.row[data-key="${key}"]`,
      )!;
    row("light.reading_lamp").focus();

    // The ceiling goes off: the reading lamp moves up a row.
    element.hass = countHass(count("1", ["light.reading_lamp"]));
    await settle(element);

    expect(element.shadowRoot!.activeElement).toBe(row("light.reading_lamp"));
    row("light.reading_lamp").click();
    expect(actions.mock.calls[0][0].detail.config.entity).toBe(
      "light.reading_lamp",
    );
  });

  it("puts the focus on close when its row is gone", async () => {
    const element = await show(
      count("2", ["light.reading_lamp", "light.ceiling"]),
    );
    badgeOf(element).click();
    await settle(element);
    element
      .shadowRoot!.querySelector<HTMLButtonElement>(
        '.row[data-key="light.ceiling"]',
      )!
      .focus();

    element.hass = countHass(count("1", ["light.reading_lamp"]));
    await settle(element);

    expect(element.shadowRoot!.activeElement?.className).toBe("close");
  });

  it("opens more info for a sensor that lists nothing, like core's badge", async () => {
    const element = await show(count("3"));
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).click();
    await settle(element);

    expect(dialogOf(element)).toBeNull();
    expect(actions.mock.calls[0][0].detail.config).toEqual({
      entity: COUNT,
      tap_action: { action: "more-info" },
    });
  });

  it("presses with Enter, like a button", async () => {
    const element = await show(count("1", ["light.ceiling"]));

    badgeOf(element).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await settle(element);

    expect(dialogOf(element)!.open).toBe(true);
  });

  it("does nothing when pressed as a preview", async () => {
    const element = await show(
      count("1", ["light.ceiling"]),
      {},
      {
        preview: true,
      },
    );
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).click();
    await settle(element);

    expect(badgeOf(element).type).toBe("badge");
    expect(dialogOf(element)).toBeNull();
    expect(actions).not.toHaveBeenCalled();
  });

  it("says so when the entity is not there, and stays", async () => {
    const element = await show(count("1"), { entity: "sensor.gone" });

    expect(element.hidden).toBe(false);
    expect(badgeOf(element).classList.contains("error")).toBe(true);
    expect(textOf(element)).toBe("<ui.badge.entity.not_found>");
  });

  it.each([
    [{ entity: 42 }, "entity must be an entity ID"],
    [{ icon: true }, "icon must be an icon"],
    [{ show_zero: "yes" }, "show_zero must be true or false"],
  ])("refuses %j written by hand", (config, message) => {
    const element = document.createElement(TAG) as BadgeElement;

    expect(() =>
      element.setConfig({ type: `custom:${TAG}`, ...config }),
    ).toThrow(message);
  });

  it("starts in the picker with the sensor of a count helper", () => {
    const hass = countHass(count("1"));

    expect(
      elementClass().getStubConfig(hass, [
        "light.ceiling",
        "binary_sensor.living_room_lights_on",
        COUNT,
      ]),
    ).toEqual({ entity: COUNT });
    expect(elementClass().getStubConfig(fakeHass())).toEqual({ entity: "" });
  });

  it("is suggested for a count helper, and nothing else", () => {
    const hass = countHass(count("1"));
    const suggest = window.customBadges!.find(
      (badge) => badge.type === TAG,
    )!.getEntitySuggestion!;

    expect(suggest(hass, COUNT)).toEqual({
      config: { type: `custom:${TAG}`, entity: COUNT },
    });
    expect(suggest(hass, "light.ceiling")).toBeNull();
    expect(suggest(hass, "binary_sensor.living_room_lights_on")).toBeNull();
  });

  it("offers only count helpers in the editor, and the zero switch", async () => {
    const form = await elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual([
      "entity",
      "name",
      "icon",
      "show_zero",
    ]);
    expect(form.schema[0].selector).toEqual({
      entity: { filter: { integration: "spook_count", domain: "sensor" } },
    });
    expect(form.schema[3].default).toBe(false);
  });

  it("leaves the words of core's options to Home Assistant", async () => {
    const form = await elementClass().getConfigForm();
    const localizeFunc = (key: string) => `<${key}>`;

    expect(form.computeLabel({ name: "entity" }, localizeFunc)).toBeUndefined();
    expect(form.computeLabel({ name: "show_zero" }, localizeFunc)).toBe(
      "<component.spook.config_panel.count_badge.editor.show_zero.name>",
    );
  });
});
