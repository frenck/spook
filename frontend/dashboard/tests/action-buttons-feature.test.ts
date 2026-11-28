import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/action-buttons-feature";
import { register } from "../src/registration";

const TAG = "spook-action-buttons-feature";
const ENTITY_ID = "cover.garage_door";

// What a feature element is to the card that holds it.
type FeatureElement = HTMLElement & {
  hass?: HomeAssistant;
  context?: { entity_id?: string; area_id?: string };
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

interface ObjectField {
  selector: Record<string, unknown>;
  label?: string;
  description?: string;
}

interface ConfigForm {
  schema: {
    name: string;
    selector: {
      object: {
        multiple: boolean;
        label_field: string;
        fields: Record<string, ObjectField>;
      };
    };
  }[];
  computeLabel(schema: { name: string }, localize: unknown): string;
  computeHelper(schema: { name: string }, localize: unknown): string;
}

const elementClass = () =>
  customElements.get(TAG) as unknown as {
    getStubConfig(): Record<string, unknown>;
    getConfigForm(): Promise<ConfigForm>;
  };

const OPEN = {
  label: "Open",
  icon: "mdi:garage-open",
  tap_action: {
    action: "perform-action",
    perform_action: "cover.open_cover",
    target: { entity_id: ENTITY_ID },
  },
};

const CLOSE = {
  label: "Close",
  icon: "mdi:garage",
  tap_action: {
    action: "perform-action",
    perform_action: "cover.close_cover",
    target: { entity_id: ENTITY_ID },
  },
};

/** Puts the feature on a page, the way a card does. */
const show = async (
  config: Record<string, unknown>,
  context: FeatureElement["context"] = { entity_id: ENTITY_ID },
  hass: HomeAssistant = fakeHass(),
): Promise<FeatureElement> => {
  const element = document.createElement(TAG) as FeatureElement;
  element.setConfig({ type: `custom:${TAG}`, ...config });
  element.hass = hass;
  element.context = context;
  document.body.append(element);
  await element.updateComplete;
  return element;
};

const buttons = (element: FeatureElement) => [
  ...element.shadowRoot!.querySelectorAll("button"),
];

/** Presses a button, and gives back what Home Assistant was asked to do. */
const press = (button: HTMLButtonElement) => {
  const actions: CustomEvent[] = [];
  const listener = (event: Event) => actions.push(event as CustomEvent);
  window.addEventListener("hass-action", listener);
  button.click();
  window.removeEventListener("hass-action", listener);
  return actions;
};

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the features editor", () => {
  it("is listed with the tag the naming rule asks for", () => {
    expect(window.customCardFeatures).toContainEqual(
      expect.objectContaining({ type: TAG, configurable: true }),
    );
  });

  it("is offered on any card that takes features, an area card too", () => {
    const hass = fakeHass();
    const isSupported = definition.isSupported!;

    expect(isSupported(hass, { entity_id: ENTITY_ID })).toBe(true);
    expect(isSupported(hass, { entity_id: "climate.living_room" })).toBe(true);
    expect(isSupported(hass, { area_id: "living_room" })).toBe(true);
  });

  it("starts with no buttons, under the type a dashboard uses", () => {
    expect(elementClass().getStubConfig()).toEqual({
      type: `custom:${TAG}`,
      buttons: [],
    });
  });

  it("has a list of buttons, each with a label, an icon, an entity, an action and a question", async () => {
    const form = await elementClass().getConfigForm();

    expect(form.schema.map((field) => field.name)).toEqual(["buttons"]);
    const list = form.schema[0].selector.object;
    expect(list.multiple).toBe(true);
    expect(list.label_field).toBe("label");
    expect(Object.keys(list.fields)).toEqual([
      "label",
      "icon",
      "entity",
      "tap_action",
      "confirmation",
    ]);
    // Home Assistant's own action editor, which knows every kind of action.
    expect(list.fields.tap_action.selector).toEqual({
      ui_action: { default_action: "none" },
    });
  });

  it("labels the form with Spook's own strings", async () => {
    // A card with this feature on it, drawn next to the editor.
    await show({ buttons: [OPEN] });
    const form = await elementClass().getConfigForm();
    const localize = vi.fn((key: string) => `<${key}>`);

    expect(form.computeLabel({ name: "buttons" }, localize)).toBe(
      "<component.spook.config_panel.action_buttons_feature.editor.buttons.name>",
    );
    expect(form.schema[0].selector.object.fields.confirmation).toMatchObject({
      label:
        "<component.spook.config_panel.action_buttons_feature.editor.confirmation.name>",
      description:
        "<component.spook.config_panel.action_buttons_feature.editor.confirmation.description>",
    });
  });
});

describe("on a card", () => {
  it("shows a button for each one configured, in that order", async () => {
    const element = await show({ buttons: [OPEN, CLOSE] });

    expect(
      buttons(element).map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open", "Close"]);
    expect(
      buttons(element).map(
        (button) =>
          button.querySelector<HTMLElement & { icon?: string }>("ha-icon")
            ?.icon,
      ),
    ).toEqual(["mdi:garage-open", "mdi:garage"]);
  });

  it("shows a button with only an icon, or only a label", async () => {
    const element = await show({
      buttons: [{ icon: "mdi:garage" }, { label: "Close" }],
    });

    const [iconOnly, labelOnly] = buttons(element);
    expect(iconOnly.querySelector("ha-icon")).not.toBeNull();
    expect(iconOnly.querySelector("span")).toBeNull();
    expect(labelOnly.querySelector("ha-icon")).toBeNull();
    expect(labelOnly.textContent?.trim()).toBe("Close");
  });

  it("leaves out a button with nothing to show", async () => {
    const element = await show({
      buttons: [{ tap_action: { action: "toggle" } }, { label: "  " }, OPEN],
    });

    expect(buttons(element)).toHaveLength(1);
  });

  it("shows nothing without buttons", async () => {
    const element = await show({});

    expect(buttons(element)).toHaveLength(0);
  });

  it("lights up while its entity is on, in the colour of that state", async () => {
    const porch = (state: string) =>
      fakeHass({
        states: {
          "light.porch": {
            entity_id: "light.porch",
            state,
            attributes: {},
            last_changed: "",
            last_updated: "",
          },
        },
      });
    const config = {
      buttons: [{ label: "Porch", entity: "light.porch" }, CLOSE],
    };

    const on = await show(config, { area_id: "living_room" }, porch("on"));
    const [porchButton, closeButton] = buttons(on);
    expect(porchButton.classList.contains("active")).toBe(true);
    expect(porchButton.style.getPropertyValue("--active-color")).toContain(
      "--state-light-on-color",
    );
    // A button without an entity of its own never lights up.
    expect(closeButton.classList.contains("active")).toBe(false);

    const off = await show(config, { area_id: "living_room" }, porch("off"));
    expect(buttons(off)[0].classList.contains("active")).toBe(false);
  });

  it("does not light up for an entity that is gone", async () => {
    const element = await show({
      buttons: [{ label: "Gone", entity: "light.gone" }],
    });

    expect(buttons(element)[0].classList.contains("active")).toBe(false);
  });

  it("refuses buttons that are not a list", () => {
    const element = document.createElement(TAG) as FeatureElement;

    expect(() =>
      element.setConfig({ type: `custom:${TAG}`, buttons: OPEN }),
    ).toThrow("buttons must be a list");
  });
});

describe("pressing a button", () => {
  it("hands its action to Home Assistant, with the card's entity", async () => {
    const element = await show({ buttons: [OPEN, CLOSE] });

    const [action] = press(buttons(element)[1]);

    expect(action.bubbles).toBe(true);
    // Out of the shadow roots of the feature and the card, up to the app.
    expect(action.composed).toBe(true);
    expect(action.detail).toEqual({
      config: { entity: ENTITY_ID, tap_action: CLOSE.tap_action },
      action: "tap",
    });
  });

  it("hands no entity on an area card, which has none", async () => {
    const element = await show(
      { buttons: [{ label: "Toggle", tap_action: { action: "toggle" } }] },
      { area_id: "living_room" },
    );

    const [action] = press(buttons(element)[0]);

    expect(action.detail.config).toEqual({
      entity: undefined,
      tap_action: { action: "toggle" },
    });
  });

  it("asks first, when the button says so", async () => {
    const element = await show({ buttons: [{ ...OPEN, confirmation: true }] });

    const [action] = press(buttons(element)[0]);

    // Home Assistant holds the action back until a yes.
    expect(action.detail.config.tap_action).toEqual({
      ...OPEN.tap_action,
      confirmation: true,
    });
  });

  it("asks with the button's own words, over those of its action", async () => {
    const question = { text: "Open the garage, with the car still in it?" };
    const element = await show({
      buttons: [
        {
          ...OPEN,
          tap_action: { ...OPEN.tap_action, confirmation: true },
          confirmation: question,
        },
      ],
    });

    const [action] = press(buttons(element)[0]);

    expect(action.detail.config.tap_action.confirmation).toEqual(question);
  });

  it("keeps the question an action asks by itself", async () => {
    const tapAction = { ...OPEN.tap_action, confirmation: { text: "Sure?" } };
    const element = await show({
      buttons: [{ ...OPEN, tap_action: tapAction, confirmation: false }],
    });

    const [action] = press(buttons(element)[0]);

    expect(action.detail.config.tap_action).toEqual(tapAction);
  });

  it("hands over its own entity, over the card's", async () => {
    const element = await show(
      {
        buttons: [
          {
            label: "Porch",
            entity: "light.porch",
            tap_action: { action: "toggle" },
          },
        ],
      },
      { area_id: "living_room" },
    );

    const [action] = press(buttons(element)[0]);

    expect(action.detail.config).toEqual({
      entity: "light.porch",
      tap_action: { action: "toggle" },
    });
  });

  it("does nothing, rather than opening more info, without an action", async () => {
    const element = await show({ buttons: [{ label: "Nothing yet" }] });

    const [action] = press(buttons(element)[0]);

    expect(action.detail.config.tap_action).toEqual({ action: "none" });
  });

  it("does not reach the card under it, which has a tap action of its own", async () => {
    const element = await show({ buttons: [OPEN] });
    const tapped = vi.fn();
    document.body.addEventListener("click", tapped);

    buttons(element)[0].click();

    document.body.removeEventListener("click", tapped);
    expect(tapped).not.toHaveBeenCalled();
  });
});
