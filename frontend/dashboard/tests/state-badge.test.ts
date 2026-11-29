import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/state-badge";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";

const TAG = "spook-state-badge";
const TEMPERATURE = "sensor.living_room_temperature";

type BadgeElement = HTMLElement & {
  hass?: HomeAssistant;
  preview: boolean;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

// What Home Assistant's own badge is handed. In a test it is a plain
// element: what matters is what it gets.
type CoreBadge = HTMLElement & {
  type: string;
  label?: string;
  iconOnly: boolean;
};
type CoreStateIcon = HTMLElement & { icon?: string };

interface ObjectField {
  selector: Record<string, unknown>;
  label?: string;
}

interface ConfigForm {
  schema: {
    name: string;
    selector?: {
      object?: { multiple: boolean; fields: Record<string, ObjectField> };
    };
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

const sensor = (state: string): HassEntity => ({
  entity_id: TEMPERATURE,
  state,
  attributes: { friendly_name: "Living room", unit_of_measurement: "°C" },
  last_changed: "2026-11-29T12:00:00+00:00",
  last_updated: "2026-11-29T12:00:00+00:00",
});

const RULES = [
  { above: 25, icon: "mdi:thermometer-alert", color: "red", text: "Too warm" },
  { below: 18, icon: "mdi:snowflake-thermometer", color: "blue" },
  { state: ["unavailable", "unknown"], icon: "mdi:thermometer-off" },
];

const show = async (
  state: string,
  config: Record<string, unknown> = {},
  { preview = false } = {},
): Promise<BadgeElement> => {
  const element = document.createElement(TAG) as BadgeElement;
  element.setConfig({
    type: `custom:${TAG}`,
    entity: TEMPERATURE,
    rules: RULES,
    ...config,
  });
  element.preview = preview;
  element.hass = fakeHass({ states: { [TEMPERATURE]: sensor(state) } });
  document.body.append(element);
  await settle(element);
  return element;
};

const badgeOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("ha-badge") as CoreBadge;
const iconOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("ha-state-icon") as CoreStateIcon | null;
const colourOf = (element: BadgeElement) =>
  badgeOf(element).style.getPropertyValue("--badge-color");
const textOf = (element: BadgeElement) => badgeOf(element).textContent?.trim();
// Home Assistant's own state display, the way the entity badge shows a state.
const stateDisplayOf = (element: BadgeElement) =>
  element.shadowRoot!.querySelector("state-display") as
    (HTMLElement & { stateObj?: HassEntity; name?: string }) | null;

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the state badge", () => {
  it("is listed in the badge picker, with a preview", () => {
    expect(window.customBadges).toContainEqual(
      expect.objectContaining({ type: TAG, preview: true }),
    );
  });

  it("takes the look of the first rule that holds", async () => {
    const warm = await show("27.3");

    expect(iconOf(warm)!.icon).toBe("mdi:thermometer-alert");
    expect(colourOf(warm)).toBe("var(--red-color)");
    expect(textOf(warm)).toBe("Too warm");
    expect(stateDisplayOf(warm)).toBeNull();

    document.body.replaceChildren();
    const cold = await show("16");

    expect(iconOf(cold)!.icon).toBe("mdi:snowflake-thermometer");
    expect(colourOf(cold)).toBe("var(--blue-color)");
    expect(stateDisplayOf(cold)!.stateObj!.state).toBe("16");
  });

  it("looks like core's entity badge when no rule holds", async () => {
    const element = await show("21");

    expect(iconOf(element)!.icon).toBeUndefined();
    expect(colourOf(element)).toBe("var(--primary-color)");
    expect(stateDisplayOf(element)!.stateObj!.state).toBe("21");
  });

  it("keeps a chosen icon when no rule holds", async () => {
    const element = await show("21", { icon: "mdi:sofa" });

    expect(iconOf(element)!.icon).toBe("mdi:sofa");
  });

  it("has a rule for unavailable, and the numbers leave it alone", async () => {
    const element = await show("unavailable");

    expect(iconOf(element)!.icon).toBe("mdi:thermometer-off");
  });

  it("shows the name above the state, or alone, like core's badge", async () => {
    const both = await show("21", { show_name: true });
    expect(badgeOf(both).label).toBe("Living room");

    document.body.replaceChildren();
    const name = await show("21", { show_name: true, show_state: false });
    expect(badgeOf(name).label).toBeUndefined();
    expect(textOf(name)).toBe("Living room");

    document.body.replaceChildren();
    const icon = await show("21", { show_state: false });
    expect(badgeOf(icon).iconOnly).toBe(true);

    document.body.replaceChildren();
    const bare = await show("21", { show_icon: false });
    expect(iconOf(bare)).toBeNull();
  });

  it("opens more info when tapped, like core's badge", async () => {
    const element = await show("21");
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).click();

    expect(badgeOf(element).type).toBe("button");
    expect(actions.mock.calls[0][0].detail).toEqual({
      config: { entity: TEMPERATURE, tap_action: undefined },
      action: "tap",
    });
  });

  it("presses with Enter, like a button", async () => {
    const element = await show("21");
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    expect(actions).toHaveBeenCalledOnce();
  });

  it("does its own tap action, and nothing with none", async () => {
    const tap_action = { action: "navigate", navigation_path: "/climate" };
    const element = await show("21", { tap_action });
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).click();

    expect(actions.mock.calls[0][0].detail.config.tap_action).toEqual(
      tap_action,
    );

    document.body.replaceChildren();
    const none = await show("21", { tap_action: { action: "none" } });
    none.addEventListener("hass-action", actions);
    badgeOf(none).click();

    expect(badgeOf(none).type).toBe("badge");
    expect(actions).toHaveBeenCalledOnce();
  });

  it("does nothing when pressed as a preview", async () => {
    const element = await show("21", {}, { preview: true });
    const actions = vi.fn();
    element.addEventListener("hass-action", actions);

    badgeOf(element).click();

    expect(actions).not.toHaveBeenCalled();
  });

  it("says so when the entity is not there", async () => {
    const element = await show("21", { entity: "sensor.gone" });

    expect(badgeOf(element).classList.contains("error")).toBe(true);
    expect(textOf(element)).toBe("<ui.badge.entity.not_found>");
  });

  it.each([
    [{ rules: "above 25" }, "rules must be a list"],
    [{ rules: ["above 25"] }, "rules[0] is not a rule"],
    [
      { rules: [{ state: "on" }, { above: "25" }] },
      "rules[1].above must be a number",
    ],
    [{ rules: [{ below: null }] }, "rules[0].below must be a number"],
    [{ rules: [{ state: "on", text: true }] }, "rules[0].text must be text"],
    [{ rules: [{ state: "on", icon: 42 }] }, "rules[0].icon must be text"],
    [
      { rules: [{ state: [true] }] },
      "rules[0].state must be a state, or a list of states",
    ],
  ])("refuses %j written by hand", (config, message) => {
    const element = document.createElement(TAG) as BadgeElement;

    expect(() =>
      element.setConfig({ type: `custom:${TAG}`, ...config }),
    ).toThrow(message);
  });

  it("starts in the picker with a sensor, and no rules yet", () => {
    const hass = fakeHass({
      states: {
        "light.kitchen": sensor("on"),
        [TEMPERATURE]: sensor("21"),
      },
    });

    expect(elementClass().getStubConfig(hass)).toEqual({
      entity: TEMPERATURE,
      rules: [],
    });
  });

  it("shows the switches of the editor at what the badge does when unset", async () => {
    const form = (await elementClass().getConfigForm()) as unknown as {
      schema: { name: string; schema?: { schema?: unknown[] }[] }[];
    };
    const content = form.schema.find((field) => field.name === "content")!;

    expect(content.schema![1].schema).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "show_name", default: false }),
        expect.objectContaining({ name: "show_state", default: true }),
        expect.objectContaining({ name: "show_icon", default: true }),
      ]),
    );
  });

  it("has an editor with a list of rules, a dialog for each", async () => {
    const form = await elementClass().getConfigForm();
    const rules = form.schema.find((field) => field.name === "rules")!;

    expect(rules.selector!.object!.multiple).toBe(true);
    expect(Object.keys(rules.selector!.object!.fields)).toEqual([
      "state",
      "state_not",
      "above",
      "below",
      "icon",
      "color",
      "text",
    ]);
  });

  it("labels a rule with the strings it just loaded, not the old ones", async () => {
    // The first time, the `localize` on `hass` has no Spook strings yet.
    const loaded = (key: string) =>
      key.endsWith("state_badge.editor.above.name") ? "Above" : "";
    await show("21");
    const element = document.querySelector(TAG) as BadgeElement;
    element.hass = fakeHass({
      states: { [TEMPERATURE]: sensor("21") },
      language: "nl",
      localize: () => "",
      loadBackendTranslation: vi.fn(async () => loaded),
    });
    await settle(element);

    const form = await elementClass().getConfigForm();
    const rules = form.schema.find((field) => field.name === "rules")!;

    expect(rules.selector!.object!.fields.above.label).toBe("Above");
  });

  it("tells the action picker which entity, so it offers what it can do", async () => {
    const form = (await elementClass().getConfigForm()) as unknown as {
      schema: {
        name: string;
        schema?: { name: string; context?: unknown }[];
      }[];
    };
    const interactions = form.schema.find(
      (field) => field.name === "interactions",
    )!;

    expect(interactions.schema![0]).toMatchObject({
      name: "tap_action",
      context: { entity_id: "entity" },
    });
  });

  it("leaves the words of core's options to Home Assistant", async () => {
    const form = await elementClass().getConfigForm();
    const localizeFunc = (key: string) => `<${key}>`;

    expect(
      form.computeLabel({ name: "show_state" }, localizeFunc),
    ).toBeUndefined();
    expect(form.computeLabel({ name: "rules" }, localizeFunc)).toBe(
      "<component.spook.config_panel.state_badge.editor.rules.name>",
    );
  });
});
