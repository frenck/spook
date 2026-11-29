/**
 * Text send: a text box under a tile, with a send button. What is typed goes
 * where the tile's entity takes text.
 *
 * - A text helper or a text entity: it becomes the value, `set_value`.
 * - A to-do list: a new item, `todo.add_item`.
 * - A notify entity: a message, `notify.send_message`.
 * - An Assist satellite: said out loud, `assist_satellite.announce`.
 *
 * A media player is not on the list. Every way to have one speak needs a
 * text to speech engine to be named, and which one, in which voice, is the
 * owner's choice, not something a card can guess.
 *
 * The box is a plain `input`. Home Assistant's own text field is not
 * loaded on every dashboard, and a card feature cannot count on it.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, query, state } from "lit/decorators.js";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, localize } from "@spook/shared/localize";
import {
  contextEntity,
  defineCardFeature,
  type CardFeatureContext,
} from "../registration";
import {
  refusalOf,
  targetOf,
  type Refusal,
  type Target,
} from "./text-send/targets";

const TAG = "spook-text-send-feature";

// How long the check mark shows after a text went out.
const DONE_FOR_MS = 1500;

// Icons from Material Design Icons.
const ICON_SEND = "M2,21L23,12L2,3V10L17,12L2,14V21Z";
const ICON_DONE = "M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z";

export interface TextSendFeatureConfig {
  type: string;
}

/** What the entity says while it has no value Spook can show. */
const NO_VALUE = new Set(["unknown", "unavailable"]);

class SpookTextSendFeature extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @property({ attribute: false }) public context?: CardFeatureContext;

  @state() private _config?: TextSendFeatureConfig;

  // What was typed, until it is sent. Nothing: the box shows the entity's
  // own value, for a text, or is empty, for everything else.
  @state() private _draft?: string;

  @state() private _sending = false;

  @state() private _failed = false;

  @state() private _done = false;

  @query("input") private _input?: HTMLInputElement;

  private _doneTimer?: ReturnType<typeof setTimeout>;

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  /** What the features editor adds when somebody picks this feature. */
  public static getStubConfig(): TextSendFeatureConfig {
    return { type: `custom:${TAG}` };
  }

  public setConfig(config: TextSendFeatureConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this._doneTimer);
    this._done = false;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("context")) {
      // Another entity: what was typed was meant for the one before.
      this._draft = undefined;
      this._failed = false;
    }

    if (!changed.has("hass") || !this.hass) {
      return;
    }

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
    const target = stateObj ? targetOf(stateObj) : undefined;
    if (!stateObj || !target) {
      return nothing;
    }

    const unavailable = stateObj.state === "unavailable";
    const isValue = target.kind === "value";
    const current =
      isValue && !NO_VALUE.has(stateObj.state) ? stateObj.state : "";
    const text = this._draft ?? current;

    // Only what somebody typed is judged. The value the entity holds was
    // taken already, and finding fault with it before anybody typed a
    // thing helps nobody.
    const refusal =
      isValue && this._draft !== undefined
        ? refusalOf(stateObj, this._draft)
        : undefined;

    const canSend =
      !unavailable &&
      !this._sending &&
      !refusal &&
      (isValue
        ? this._draft !== undefined && this._draft !== current
        : text.trim() !== "");

    const label = localize(this.hass, `text_send_feature.send.${target.kind}`);
    const placeholder = localize(
      this.hass,
      `text_send_feature.placeholder.${target.kind}`,
    );
    const invalid = Boolean(refusal) || this._failed;

    return html`
      <form
        class=${invalid ? "invalid" : ""}
        aria-busy=${this._sending ? "true" : "false"}
        @submit=${this._submit}
        @click=${this._stop}
      >
        <div class="field">
          <input
            type=${
              isValue && stateObj.attributes.mode === "password"
                ? "password"
                : "text"
            }
            .value=${text}
            placeholder=${placeholder}
            aria-label=${placeholder}
            aria-invalid=${invalid ? "true" : "false"}
            aria-describedby=${refusal ? "refusal" : nothing}
            autocomplete="off"
            autocapitalize=${isValue ? "off" : "sentences"}
            enterkeyhint=${isValue ? "done" : "send"}
            ?disabled=${unavailable}
            ?readonly=${this._sending}
            @input=${this._typed}
            @keydown=${this._keydown}
            @focus=${this._focused}
          />
        </div>
        <button
          type="submit"
          title=${label}
          aria-label=${label}
          ?disabled=${!canSend}
          class=${this._sending ? "sending" : ""}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            ${svg`<path d=${this._done ? ICON_DONE : ICON_SEND}></path>`}
          </svg>
        </button>
      </form>
      ${
        refusal
          ? html`<div class="refusal" id="refusal">
              ${this._refusalText(refusal)}
            </div>`
          : nothing
      }
    `;
  }

  private _refusalText(refusal: Refusal): string {
    switch (refusal.reason) {
      case "too_short":
        return localize(this.hass!, "text_send_feature.refused.too_short", {
          min: refusal.min,
        });
      case "too_long":
        return localize(this.hass!, "text_send_feature.refused.too_long", {
          max: refusal.max,
        });
      case "pattern":
        return localize(this.hass!, "text_send_feature.refused.pattern");
    }
  }

  /** The tile under it has a tap action of its own. */
  private _stop(event: Event): void {
    event.stopPropagation();
  }

  private _typed(event: InputEvent): void {
    this._draft = (event.target as HTMLInputElement).value;
    this._failed = false;
  }

  private _keydown(event: KeyboardEvent): void {
    // Escape takes it back: the value it was, or an empty box. Not while it
    // is on its way: if it fails, the text has to be there to try again.
    if (event.key === "Escape" && this._draft !== undefined && !this._sending) {
      event.stopPropagation();
      this._draft = undefined;
      this._failed = false;
    }
  }

  /**
   * On a phone, the keyboard takes the bottom half of the screen. Browsers
   * scroll a box they focus into view, but some do it before the keyboard
   * is up, and the box ends up under it. Once more after the screen got
   * smaller puts it back in sight.
   */
  private _focused(): void {
    const viewport = window.visualViewport;
    if (!viewport) {
      return;
    }

    const bringBack = () => {
      if (this._input && this.shadowRoot?.activeElement === this._input) {
        this._input.scrollIntoView({ block: "nearest" });
      }
    };
    viewport.addEventListener("resize", bringBack, { once: true });
    this._input?.addEventListener(
      "blur",
      () => viewport.removeEventListener("resize", bringBack),
      { once: true },
    );
  }

  private async _submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();

    const stateObj = contextEntity(this.hass!, this.context!);
    const target = stateObj ? targetOf(stateObj) : undefined;
    if (!stateObj || !target || this._sending) {
      return;
    }

    const text = this._draft ?? "";
    if (!this._accepts(stateObj, target, text)) {
      return;
    }

    this._sending = true;
    this._failed = false;

    try {
      // A failure shows in a toast by itself, translated: Home Assistant
      // does that for every action a card performs.
      await this.hass!.callService(
        target.domain,
        target.service,
        { [target.field]: text },
        { entity_id: stateObj.entity_id },
      );
    } catch {
      // What was typed stays, to try again or to fix.
      this._failed = true;
      return;
    } finally {
      this._sending = false;
    }

    // A text now shows its new value, from the entity. Everything else
    // empties, ready for the next one.
    this._draft = undefined;
    this._showDone();
  }

  /** The same rules the button follows, for an Enter that gets here. */
  private _accepts(
    stateObj: HassEntity,
    target: Target,
    text: string,
  ): boolean {
    if (stateObj.state === "unavailable") {
      return false;
    }
    if (target.kind === "value") {
      return this._draft !== undefined && !refusalOf(stateObj, text);
    }
    return text.trim() !== "";
  }

  private _showDone(): void {
    clearTimeout(this._doneTimer);
    this._done = true;
    this._doneTimer = setTimeout(() => {
      this._done = false;
    }, DONE_FOR_MS);
  }

  static styles = css`
    :host {
      display: block;
    }
    form {
      display: flex;
      gap: var(--feature-button-spacing, 12px);
      height: var(--feature-height, 42px);
      margin: 0;
    }
    /* Drawn like Home Assistant's own control buttons, from the same
       variables a card hands its features. */
    .field,
    button {
      position: relative;
      z-index: 0;
      border-radius: var(--feature-border-radius, 12px);
      overflow: hidden;
      transition: box-shadow 180ms ease-in-out;
    }
    .field::before,
    button::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      background-color: var(--disabled-color);
      opacity: 0.2;
      pointer-events: none;
      transition: opacity 180ms ease-in-out;
    }
    .field {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
    }
    .field:focus-within {
      box-shadow: 0 0 0 2px var(--feature-color, var(--primary-color));
    }
    .invalid .field,
    .invalid .field:focus-within {
      box-shadow: 0 0 0 2px var(--error-color);
    }
    input {
      flex: 1;
      min-width: 0;
      margin: 0;
      padding: 0 12px;
      border: none;
      background: none;
      color: var(--primary-text-color);
      font-family: var(--ha-font-family-body);
      /* At 16px and up, a phone does not zoom in on the box. */
      font-size: max(16px, var(--ha-font-size-m, 14px));
      outline: none;
    }
    input::placeholder {
      color: var(--secondary-text-color);
      opacity: 1;
    }
    input:disabled {
      cursor: not-allowed;
      color: var(--disabled-text-color);
    }
    button {
      flex: none;
      width: var(--feature-height, 42px);
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0;
      padding: 0;
      border: none;
      background: none;
      color: var(--feature-color, var(--primary-color));
      cursor: pointer;
      outline: none;
      -webkit-tap-highlight-color: transparent;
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
      width: 20px;
      height: 20px;
      fill: currentColor;
    }
    /* On its way: the icon breathes, until Home Assistant answers. */
    .sending svg {
      animation: sending 900ms ease-in-out infinite alternate;
    }
    @keyframes sending {
      to {
        opacity: 0.3;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .sending svg {
        animation: none;
        opacity: 0.5;
      }
    }
    .refusal {
      margin-top: 4px;
      padding: 0 4px;
      color: var(--error-color);
      font-family: var(--ha-font-family-body);
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
  `;
}

export default defineCardFeature({
  tag: TAG,
  element: SpookTextSendFeature,
  name: "Text send (Spook)",
  // Nothing to set: no editor.
  configurable: false,
  // A tile of an entity that takes text. The area card has no entity, and a
  // thermostat or humidifier card never shows one that does.
  isSupported: (hass, context) => {
    const stateObj = contextEntity(hass, context);
    return Boolean(stateObj && targetOf(stateObj));
  },
});
