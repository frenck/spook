/**
 * The state badge: Home Assistant's entity badge, with rules. Each rule is a
 * condition on the state and a look: an icon, a colour, a text. The first
 * rule that holds wins. None holds: the badge looks like the entity badge.
 *
 * Built from Home Assistant's own `ha-badge` and `ha-state-icon`, which
 * every dashboard has loaded for the entity badge, so the two look the same
 * in every theme. Tapping it does what tapping the entity badge does: more
 * info, unless `tap_action` says otherwise. Hold and double tap are not
 * here: nobody asked.
 *
 * Showing it only while a rule holds is not an option of this badge: the
 * visibility tab of every badge does that already, with the same conditions.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import { loadTranslations, translationKey } from "@spook/shared/localize";
import { defineBadge } from "../registration";
import { fireTapAction } from "./common/cards";
import { normalColour, ruleColour } from "./state-badge/colour";
import { holdingRule, type StateRule } from "./state-badge/rules";

const TAG = "spook-state-badge";

/** An action, as a card's `tap_action` holds it. Home Assistant reads it. */
interface ActionConfig {
  action: string;
  [key: string]: unknown;
}

/** The options of Home Assistant's entity badge this one takes, plus `rules`. */
export interface StateBadgeConfig {
  type: string;
  entity?: string;
  /** A name, or what the name picker of Home Assistant makes of one. */
  name?: unknown;
  icon?: string;
  color?: string;
  show_name?: boolean;
  show_state?: boolean;
  show_icon?: boolean;
  tap_action?: ActionConfig;
  rules?: StateRule[];
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/** The options the entity badge of Home Assistant has words for itself. */
const CORE_FIELDS = new Set([
  "entity",
  "name",
  "icon",
  "color",
  "show_name",
  "show_state",
  "show_icon",
  "tap_action",
  "content",
  "interactions",
]);

/**
 * The `hass` the last of these badges was drawn with. See the action
 * buttons feature: the editor form is asked for without one, and the labels
 * of the fields of a rule are fixed when the form is made.
 */
let latestHass: HomeAssistant | undefined;

const isNumber = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value);

/** What is wrong with a rule, for a dashboard written by hand. */
const ruleProblem = (rule: unknown, index: number): string | undefined => {
  const where = `rules[${index}]`;

  if (typeof rule !== "object" || rule === null || Array.isArray(rule)) {
    return `${where} is not a rule`;
  }

  const { above, below } = rule as StateRule;
  if (above !== undefined && !isNumber(above)) {
    return `${where}.above must be a number`;
  }
  if (below !== undefined && !isNumber(below)) {
    return `${where}.below must be a number`;
  }

  for (const key of ["state", "state_not"] as const) {
    const value = (rule as StateRule)[key];
    const values = Array.isArray(value) ? value : [value];
    if (
      value !== undefined &&
      !values.every((item) => typeof item === "string" || isNumber(item))
    ) {
      return `${where}.${key} must be a state, or a list of states`;
    }
  }

  // YAML turns an unquoted `true` or `42` into something that is not text.
  for (const key of ["icon", "color", "text"] as const) {
    const value = (rule as StateRule)[key];
    if (value !== undefined && typeof value !== "string") {
      return `${where}.${key} must be text`;
    }
  }

  return undefined;
};

class SpookStateBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  @state() private _config?: StateBadgeConfig;

  /** What the badge picker adds: a sensor, like the entity badge picks. */
  public static getStubConfig(
    hass: HomeAssistant,
    entities: string[] = [],
  ): Omit<StateBadgeConfig, "type"> {
    const candidates = entities.length ? entities : Object.keys(hass.states);
    const entity = candidates.find((entityId) =>
      /^(binary_sensor|sensor)\./.test(entityId),
    );

    return { entity: entity ?? "", rules: [] };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static async getConfigForm() {
    const hass = latestHass;

    // The `localize` this resolves with has Spook's strings in it. The one
    // on `hass` does not yet, the first time: Home Assistant hands out a
    // new `hass` for that later, and the labels of a rule are fixed now.
    const localizeFunc = hass
      ? ((await loadTranslations(hass).catch(() => undefined)) ?? hass.localize)
      : undefined;

    const key = (name: string, part: "name" | "description") =>
      `state_badge.editor.${name}.${part}`;
    const text = (name: string, part: "name" | "description") =>
      localizeFunc?.(translationKey(key(name, part))) || undefined;
    const field = (name: string, selector: Record<string, unknown>) => ({
      selector,
      label: text(name, "name"),
      description: text(name, "description"),
    });

    // Not Home Assistant's state picker: it needs an entity, and the dialog
    // of a rule is not told the badge's. So a list to pick from, the states
    // most rules are about, and any other typed in. On and off as Home
    // Assistant stores them, since that is what a rule compares; the other
    // two in Home Assistant's own words.
    const states = {
      select: {
        multiple: true,
        custom_value: true,
        options: [
          { value: "on", label: "on" },
          { value: "off", label: "off" },
          ...["unavailable", "unknown"].map((value) => ({
            value,
            label: localizeFunc?.(`state.default.${value}`) || value,
          })),
        ],
      },
    };

    return {
      schema: [
        { name: "entity", required: true, selector: { entity: {} } },
        {
          name: "rules",
          selector: {
            object: {
              multiple: true,
              fields: {
                state: field("state", states),
                state_not: field("state_not", states),
                above: field("above", { number: { mode: "box", step: "any" } }),
                below: field("below", { number: { mode: "box", step: "any" } }),
                icon: field("icon", { icon: {} }),
                color: field("color", {
                  ui_color: { default_color: "state", include_state: true },
                }),
                text: field("text", { text: {} }),
              },
            },
          },
        },
        {
          name: "content",
          type: "expandable",
          flatten: true,
          schema: [
            {
              name: "name",
              selector: { entity_name: {} },
              context: { entity: "entity" },
            },
            {
              name: "",
              type: "grid",
              schema: [
                {
                  name: "icon",
                  selector: { icon: {} },
                  context: { icon_entity: "entity" },
                },
                {
                  name: "color",
                  selector: {
                    ui_color: { default_color: "state", include_state: true },
                  },
                },
                // The switches show the default when the option is not
                // set, the way the badge falls back to it below.
                ...(
                  [
                    ["show_name", false],
                    ["show_state", true],
                    ["show_icon", true],
                  ] as const
                ).map(([name, shown]) => ({
                  name,
                  default: shown,
                  selector: { boolean: {} },
                })),
              ],
            },
          ],
        },
        {
          name: "interactions",
          type: "expandable",
          flatten: true,
          schema: [
            {
              name: "tap_action",
              selector: { ui_action: { default_action: "more-info" } },
              // So the action picker leaves out what this entity cannot do,
              // like toggling a sensor.
              context: { entity_id: "entity" },
            },
          ],
        },
      ],
      // The options the entity badge has too go by its words, translated
      // in every language Home Assistant speaks.
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        CORE_FIELDS.has(schema.name)
          ? undefined
          : localizeFunc(translationKey(key(schema.name, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        CORE_FIELDS.has(schema.name)
          ? undefined
          : localizeFunc(translationKey(key(schema.name, "description"))) ||
            undefined,
    };
  }

  public setConfig(config: StateBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    if (config.rules !== undefined) {
      if (!Array.isArray(config.rules)) {
        throw new Error("rules must be a list");
      }

      const problem = config.rules
        .map((rule, index) => ruleProblem(rule, index))
        .find(Boolean);
      if (problem) {
        throw new Error(problem);
      }
    }

    this._config = config;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      latestHass = this.hass;
    }
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const hass = this.hass;
    const config = this._config;
    const stateObj = config.entity ? hass.states[config.entity] : undefined;

    if (!stateObj) {
      return html`
        <ha-badge .label=${config.entity} class="error">
          <ha-icon slot="icon" icon="mdi:alert-circle"></ha-icon>
          ${hass.localize("ui.badge.entity.not_found")}
        </ha-badge>
      `;
    }

    const rule = holdingRule(config.rules, stateObj);
    const colour = rule
      ? ruleColour(rule, stateObj, config.color)
      : normalColour(stateObj, config.color);
    const icon = rule?.icon || config.icon;

    const name = hass.formatEntityName(stateObj, config.name);
    // Without a text of the rule, the state the way the entity badge shows
    // it: with a light's brightness, a timer counting down. Home
    // Assistant's own `state-display`, loaded for the entity badge.
    const ruleText = rule?.text?.trim();
    const stateText =
      ruleText ||
      html`<state-display .stateObj=${stateObj} .name=${name}></state-display>`;

    // The defaults of the entity badge: the state and the icon, no name.
    const showState = config.show_state ?? true;
    const showName = config.show_name ?? false;
    const showIcon = config.show_icon ?? true;

    const label = showState && showName ? name : undefined;
    const content = showState ? stateText : showName ? name : undefined;

    // A preview, like in the badge picker, shows what is there and does
    // nothing when pressed.
    const pressable = !this.preview && config.tap_action?.action !== "none";

    return html`
      <ha-badge
        .type=${pressable ? "button" : "badge"}
        .label=${label}
        .accessibleLabel=${name}
        .iconOnly=${!content}
        style=${styleMap({ "--badge-color": colour })}
        @click=${pressable ? this._press : nothing}
        @keydown=${pressable ? this._pressByKey : nothing}
      >
        ${
          showIcon
            ? html`<ha-state-icon
                slot="icon"
                .stateObj=${stateObj}
                .icon=${icon}
              ></ha-state-icon>`
            : nothing
        }
        ${content ?? nothing}
      </ha-badge>
    `;
  }

  private _press = (): void => {
    fireTapAction(this, {
      entity: this._config!.entity,
      tap_action: this._config!.tap_action,
    });
  };

  // `ha-badge` is a button for the keyboard, but does not press itself.
  private _pressByKey = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();
    this._press();
  };

  static styles = css`
    :host {
      display: block;
    }
    ha-badge.error {
      --badge-color: var(--red-color);
    }
  `;
}

export default defineBadge({
  tag: TAG,
  element: SpookStateBadge,
  name: "State (Spook)",
  description:
    "An entity badge whose icon, color and text follow rules on its state: above 25, red with a warning icon. No templates.",
  preview: true,
  documentationURL: "https://spook.boo/state-badge",
});
