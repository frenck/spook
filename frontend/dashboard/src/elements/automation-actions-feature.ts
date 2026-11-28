/**
 * Automation actions: buttons under the tile card of an automation, for the
 * actions Spook adds to automations.
 *
 * - Run: `automation.run`, as if one of its triggers fired.
 * - While it is on, snooze it for a while: `automation.snooze`.
 * - While it is off, turn it on for a while: `automation.turn_on_for`.
 *
 * A snooze only makes sense for an automation that is on, and turning one
 * on for a while only for one that is off, so the feature shows whichever
 * fits. Never both: a tile has room for four or five buttons, not eight.
 *
 * While Spook holds the automation, the durations make way for when it goes
 * back: "Back at 14:30" for a snooze, "On until 14:30" for one turned on for
 * a while. Offering "turn on for an hour" on a snoozed automation would be a
 * trap anyway: an hour later it goes off, and stays off.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { HeldAutomations } from "@spook/shared/websocket/held-automations-subscribe";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import {
  contextEntity,
  defineCardFeature,
  type CardFeatureContext,
} from "../registration";
import {
  DEFAULT_DURATIONS,
  DURATION_CHOICES,
  formatDuration,
  usableDurations,
} from "./automation-actions/durations";
import { watchHeldAutomations } from "./automation-actions/held-automations";
import { formatUntil } from "./automation-actions/until";

const TAG = "spook-automation-actions-feature";

// The icons of the actions themselves, from Material Design Icons, so the
// button looks like the action does in the action picker.
const ICON_RUN =
  "M12,20C7.59,20 4,16.41 4,12C4,7.59 7.59,4 12,4C16.41,4 20,7.59 20,12C20,16.41 16.41,20 12,20M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M10,16.5L16,12L10,7.5V16.5Z";
const ICON_SNOOZE =
  "M23,12H17V10L20.39,6H17V4H23V6L19.62,10H23V12M15,16H9V14L12.39,10H9V8H15V10L11.62,14H15V16M7,20H1V18L4.39,14H1V12H7V14L3.62,18H7V20Z";
const ICON_TURN_ON_FOR =
  "M15 3H9V1H15V3M13 19C13 20.03 13.26 21 13.71 21.83C13.16 21.94 12.59 22 12 22C7.03 22 3 17.97 3 13S7.03 4 12 4C14.12 4 16.07 4.74 17.62 6L19.04 4.56C19.55 5 20 5.46 20.45 5.97L19.03 7.39C20.26 8.93 21 10.88 21 13C21 13.12 21 13.23 21 13.35C20.36 13.13 19.7 13 19 13C15.69 13 13 15.69 13 19M13 7H11V14H13V7M17 16V22L22 19L17 16Z";

export interface AutomationActionsFeatureConfig {
  type: string;
  /** Offered to snooze it for, or to turn it on for, as `HH:MM:SS`. */
  durations?: string[];
  /** The trigger ID that Run runs it by. */
  trigger?: string;
  /** Whether Run skips the conditions. */
  skip_condition?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

type HoldAction = "snooze" | "turn_on_for";

interface Button {
  /** Read out, and shown on hover. */
  label: string;
  /** The path of the icon. */
  icon: string;
  /** Shown next to the icon, if there is room for more than an icon. */
  text?: string;
  /** Shown instead of the text, on a button too narrow for it. */
  narrowText?: string;
  disabled: boolean;
  action: () => void;
}

const isAutomation = (entityId: string | undefined): boolean =>
  entityId?.startsWith("automation.") ?? false;

class SpookAutomationActionsFeature extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @property({ attribute: false }) public context?: CardFeatureContext;

  @state() private _config?: AutomationActionsFeatureConfig;

  // Every automation Spook holds, from the one subscription the page shares.
  @state() private _held: HeldAutomations = {};

  private _stopWatching?: () => void;

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  /** What the features editor adds when somebody picks this feature. */
  public static getStubConfig(): AutomationActionsFeatureConfig {
    return { type: `custom:${TAG}`, durations: [...DEFAULT_DURATIONS] };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    // The language Home Assistant shows, which it writes on the page.
    const language = document.documentElement.lang || "en";
    const field = (schema: FormField, part: "name" | "description") =>
      `automation_actions_feature.editor.${schema.name}.${part}`;

    return {
      schema: [
        {
          name: "durations",
          selector: {
            select: {
              multiple: true,
              mode: "list",
              options: DURATION_CHOICES.map((duration) => ({
                value: duration,
                label: formatDuration(language, duration, "long"),
              })),
            },
          },
        },
        { name: "trigger", selector: { text: {} } },
        { name: "skip_condition", selector: { boolean: {} } },
      ],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))),
    };
  }

  public setConfig(config: AutomationActionsFeatureConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  public connectedCallback(): void {
    super.connectedCallback();
    this._watch();
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopWatching?.();
    this._stopWatching = undefined;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("hass") || !this.hass) {
      return;
    }

    // The first `hass` arrives after the tile put this on the page.
    this._watch();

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
    if (!this.hass || !this.context || !this._config) {
      return nothing;
    }

    const stateObj = contextEntity(this.hass, this.context);
    if (!stateObj || !isAutomation(stateObj.entity_id)) {
      return nothing;
    }

    const disabled = stateObj.state === "unavailable";
    const holdAction: HoldAction =
      stateObj.state === "on" ? "snooze" : "turn_on_for";
    const holdIcon = holdAction === "snooze" ? ICON_SNOOZE : ICON_TURN_ON_FOR;

    // Only while it is in the state it is held in. Spook writes a hold down
    // a moment before it moves the automation, and a tile that said "back
    // at" while it is still on would be wrong for that moment.
    const held = this._held[stateObj.entity_id];
    const holding = held?.state === stateObj.state ? held : undefined;

    return html`
      <div class="buttons">
        ${this._button({
          label: localize(this.hass, "automation_actions_feature.run"),
          icon: ICON_RUN,
          disabled,
          action: () => this._run(),
        })}
        ${
          holding
            ? this._until(holding.state, holding.until)
            : usableDurations(this._config.durations).map((duration) =>
                this._button({
                  label: localize(
                    this.hass!,
                    `automation_actions_feature.${holdAction}`,
                    {
                      duration: formatDuration(
                        this.hass!.language,
                        duration,
                        "long",
                      ),
                    },
                  ),
                  icon: holdIcon,
                  text: formatDuration(this.hass!.language, duration, "short"),
                  narrowText: formatDuration(
                    this.hass!.language,
                    duration,
                    "narrow",
                  ),
                  disabled,
                  action: () => this._hold(holdAction, duration),
                }),
              )
        }
      </div>
    `;
  }

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchHeldAutomations(this.hass, (held) => {
      this._held = held;
    });
  }

  /** When a held automation goes back, in place of the durations. */
  private _until(state: "on" | "off", until: string) {
    const text = localize(
      this.hass!,
      `automation_actions_feature.${state === "off" ? "back_at" : "on_until"}`,
      { time: formatUntil(this.hass!, new Date(until)) },
    );

    return html`
      <div class="until" title=${text}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          ${svg`<path d=${state === "off" ? ICON_SNOOZE : ICON_TURN_ON_FOR}></path>`}
        </svg>
        <time datetime=${until}>${text}</time>
      </div>
    `;
  }

  private _button({ label, icon, text, narrowText, disabled, action }: Button) {
    return html`
      <button
        type="button"
        class=${text ? "with-text" : ""}
        title=${label}
        aria-label=${label}
        ?disabled=${disabled}
        @click=${(event: Event) => {
          // The tile under it has a tap action of its own.
          event.stopPropagation();
          action();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          ${svg`<path d=${icon}></path>`}
        </svg>
        ${text ? html`<span class="text">${text}</span>` : nothing}
        ${narrowText ? html`<span class="narrow">${narrowText}</span>` : nothing}
      </button>
    `;
  }

  private _run(): void {
    const { trigger, skip_condition } = this._config!;
    const data: Record<string, unknown> = {};

    if (trigger?.trim()) {
      data.trigger = trigger.trim();
    }
    if (skip_condition) {
      data.skip_condition = true;
    }

    this._call("run", data);
  }

  private _hold(action: HoldAction, duration: string): void {
    this._call(action, { duration });
  }

  /**
   * Performs one of Spook's automation actions on this automation. A failure,
   * like an automation with more triggers than Run can pick from, shows in a
   * toast: Home Assistant does that by itself, with Spook's own message.
   */
  private _call(service: string, data: Record<string, unknown>): void {
    this.hass!.callService("automation", service, data, {
      entity_id: this.context!.entity_id,
    }).catch(() => {
      // Shown already, see above.
    });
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
      padding: 0;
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
    button:hover:not(:disabled)::before {
      opacity: 0.3;
    }
    button:focus-visible {
      box-shadow: 0 0 0 2px var(--feature-color, var(--secondary-text-color));
    }
    button:disabled {
      cursor: not-allowed;
      color: var(--disabled-text-color);
    }
    svg {
      flex: none;
      width: 20px;
      height: 20px;
      fill: currentColor;
    }
    span {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .narrow {
      display: none;
    }
    /* When it goes back, where the durations were. Text, not a button: it
       does nothing when tapped, so it should not look like it would. */
    .until {
      flex: 3 1 0;
      min-width: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      color: var(--secondary-text-color);
      font-family: var(--ha-font-family-body);
      font-weight: var(--ha-font-weight-medium, 500);
    }
    .until time {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    /* A tile half a section wide leaves a button too narrow for an icon and
       a duration. The duration is what tells the buttons apart, so the icon
       gives way, and on the narrowest it shortens to "1h". A browser without
       container queries shows both, and cuts the text off. */
    button {
      container-type: inline-size;
    }
    @container (max-width: 80px) {
      .with-text svg {
        display: none;
      }
    }
    @container (max-width: 52px) {
      .text {
        display: none;
      }
      .narrow {
        display: inline;
      }
    }
  `;
}

export default defineCardFeature({
  tag: TAG,
  element: SpookAutomationActionsFeature,
  name: "Automation actions (Spook)",
  configurable: true,
  isSupported: (hass, context) =>
    isAutomation(contextEntity(hass, context)?.entity_id),
});
