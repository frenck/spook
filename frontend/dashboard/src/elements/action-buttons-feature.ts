/**
 * Action buttons: a row of buttons under a card, each doing whatever its
 * owner picked, with an "are you sure?" first when asked for.
 *
 * Every card that takes features takes this one: a tile, an area, a
 * thermostat, a humidifier. The buttons do not care what the card shows.
 *
 * A button hands its action to Home Assistant, the way Home Assistant's own
 * cards do: with a `hass-action` event. So every action a card can do, this
 * can do, and Home Assistant asks the question, shows a failure, and buzzes
 * the phone, all by itself and in its own words. Nothing of that is copied in
 * here.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineCardFeature, type CardFeatureContext } from "../registration";
import { activeColour } from "./action-buttons/state";

const TAG = "spook-action-buttons-feature";

/**
 * What Home Assistant shows before it acts. `true` asks with its own words.
 * The same shape as `confirmation` on any action of a card.
 */
export type Confirmation =
  | boolean
  | {
      text?: string;
      title?: string;
      confirm_text?: string;
      dismiss_text?: string;
      exemptions?: { user: string }[];
    };

/** An action, as a card's `tap_action` holds it. Home Assistant reads it. */
export interface ActionConfig {
  action: string;
  confirmation?: Confirmation;
  [key: string]: unknown;
}

export interface ActionButton {
  /** Shown on the button, and read out. */
  label?: string;
  /** An icon, like `mdi:garage-open`. */
  icon?: string;
  /**
   * The entity the button is about. It lights up while that one is on, and
   * toggle and more info act on it. The card's own entity, when left out.
   */
  entity?: string;
  /** What pressing it does. Nothing, when left out. */
  tap_action?: ActionConfig;
  /** Ask first. Wins over a `confirmation` in `tap_action`. */
  confirmation?: Confirmation;
}

export interface ActionButtonsFeatureConfig {
  type: string;
  buttons?: ActionButton[];
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/**
 * The `hass` the last of these buttons was drawn with.
 *
 * The editor form is asked for without one, and the labels of the fields of
 * a button are fixed when it is made: no `computeLabel` reaches them. The
 * card being edited is drawn next to the editor, with this feature on it,
 * so by the time someone opens the editor there is one.
 */
let latestHass: HomeAssistant | undefined;

/** The action a button hands over, with the question in it if it asks one. */
export const actionOf = (button: ActionButton): ActionConfig => {
  const action = button.tap_action ?? { action: "none" };

  if (!button.confirmation) {
    return action;
  }

  return { ...action, confirmation: button.confirmation };
};

/** A button with neither a label nor an icon has nothing to show. */
const isShown = (button: ActionButton): boolean =>
  Boolean(button.label?.trim() || button.icon?.trim());

class SpookActionButtonsFeature extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @property({ attribute: false }) public context?: CardFeatureContext;

  @state() private _config?: ActionButtonsFeatureConfig;

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  /** What the features editor adds when somebody picks this feature. */
  public static getStubConfig(): ActionButtonsFeatureConfig {
    return { type: `custom:${TAG}`, buttons: [] };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static async getConfigForm() {
    const hass = latestHass;
    if (hass) {
      await loadTranslations(hass).catch(() => {
        // Without them, the fields go by their names.
      });
    }

    const key = (name: string, part: "name" | "description") =>
      `action_buttons_feature.editor.${name}.${part}`;
    const text = (name: string, part: "name" | "description") =>
      hass ? localize(hass, key(name, part)) || undefined : undefined;
    const field = (name: string, selector: Record<string, unknown>) => ({
      selector,
      label: text(name, "name"),
      description: text(name, "description"),
    });

    return {
      schema: [
        {
          name: "buttons",
          selector: {
            object: {
              multiple: true,
              label_field: "label",
              description_field: "icon",
              fields: {
                label: field("label", { text: {} }),
                icon: field("icon", { icon: {} }),
                entity: field("entity", { entity: {} }),
                tap_action: field("tap_action", {
                  ui_action: { default_action: "none" },
                }),
                confirmation: field("confirmation", { boolean: {} }),
              },
            },
          },
        },
      ],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(key(schema.name, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(key(schema.name, "description"))),
    };
  }

  public setConfig(config: ActionButtonsFeatureConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    if (config.buttons !== undefined && !Array.isArray(config.buttons)) {
      throw new Error("buttons must be a list");
    }
    this._config = config;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("hass") || !this.hass) {
      return;
    }
    latestHass = this.hass;

    // Loading them again is cheap, but asked on every state change of the
    // whole house it adds up.
    if (this.hass.language !== this._translationsLanguage) {
      this._translationsLanguage = this.hass.language;
      loadTranslations(this.hass).catch((error: unknown) => {
        console.error("Spook could not load its strings", error);
      });
    }
  }

  protected render() {
    const buttons = (this._config?.buttons ?? []).filter(isShown);
    if (!this.hass || !this.context || !buttons.length) {
      return nothing;
    }

    return html`
      <div class="buttons">
        ${buttons.map((button) => this._button(button))}
      </div>
    `;
  }

  private _button(button: ActionButton) {
    const label = button.label?.trim();
    const icon = button.icon?.trim();

    // Only an entity the button names lights it up. The card shows the
    // state of its own entity already.
    const stateObj = button.entity
      ? this.hass!.states[button.entity]
      : undefined;
    const colour = stateObj ? activeColour(stateObj) : undefined;
    const classes = [icon && label ? "with-icon" : "", colour ? "active" : ""];

    return html`
      <button
        type="button"
        class=${classes.join(" ").trim()}
        style=${colour ? `--active-color: ${colour}` : nothing}
        title=${label || nothing}
        aria-label=${label || nothing}
        @click=${(event: Event) => {
          // The card under it has a tap action of its own.
          event.stopPropagation();
          this._press(button);
        }}
      >
        ${icon ? html`<ha-icon .icon=${icon}></ha-icon>` : nothing}
        ${label ? html`<span>${label}</span>` : nothing}
      </button>
    `;
  }

  /**
   * Hands the action to Home Assistant, which asks first if it should, and
   * then does it. The button's entity goes with it, or else the card's,
   * for the actions that act on "this one", like toggle and more info. An
   * area card has none of its own, and Home Assistant says so when such an
   * action is pressed there on a button without one.
   */
  private _press(button: ActionButton): void {
    this.dispatchEvent(
      new CustomEvent("hass-action", {
        bubbles: true,
        composed: true,
        detail: {
          config: {
            entity: button.entity || this.context?.entity_id,
            tap_action: actionOf(button),
          },
          action: "tap",
        },
      }),
    );
  }

  static styles = css`
    :host {
      display: block;
    }
    .buttons {
      display: flex;
      gap: var(--feature-button-spacing, 12px);
      height: var(--feature-height, 42px);
    }
    /* Drawn like Home Assistant's own control buttons, from the same
       variables a card hands its features. */
    button {
      flex: 1 1 0;
      min-width: 0;
      position: relative;
      z-index: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      margin: 0;
      padding: 0 8px;
      border: none;
      border-radius: var(--feature-border-radius, 12px);
      background: none;
      color: var(--primary-text-color);
      font-family: var(--ha-font-family-body);
      font-size: inherit;
      font-weight: var(--ha-font-weight-medium, 500);
      line-height: inherit;
      cursor: pointer;
      overflow: hidden;
      outline: none;
      -webkit-tap-highlight-color: transparent;
      transition: box-shadow 180ms ease-in-out;
      container-type: inline-size;
    }
    button::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      background-color: var(--disabled-color);
      opacity: 0.2;
      transition: opacity 180ms ease-in-out;
    }
    button:hover::before {
      opacity: 0.3;
    }
    /* Lit up like Home Assistant's own area controls, in the colour of the
       entity's state. */
    button.active::before {
      background-color: var(--active-color);
    }
    button.active ha-icon {
      color: var(--active-color);
    }
    button:focus-visible {
      box-shadow: 0 0 0 2px var(--feature-color, var(--secondary-text-color));
    }
    ha-icon {
      flex: none;
      --mdc-icon-size: 20px;
    }
    span {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    /* Five buttons on a tile half a section wide leave no room for an icon
       and a label. The icon is what people pick out at a glance, so the
       label gives way; it is still on hover and read out. A browser without
       container queries shows both, and cuts the label off. */
    @container (max-width: 72px) {
      .with-icon span {
        display: none;
      }
    }
  `;
}

export default defineCardFeature({
  tag: TAG,
  element: SpookActionButtonsFeature,
  name: "Action buttons (Spook)",
  configurable: true,
  // Any card that takes features, on anything: the buttons do not depend on
  // what the card is about.
  isSupported: () => true,
});
