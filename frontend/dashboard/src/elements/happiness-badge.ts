/**
 * Spook's happiness, as a badge: the ghost in his mood, and the number.
 *
 * The same sensors as the happiness card, found the same way. Selecting it
 * opens the more info dialog of the happiness sensor. Right after a start,
 * before there is a number, it is the ghost looking around, on his own.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, localize } from "@spook/shared/localize";
import { defineBadge } from "../registration";
import { fireTapAction, setShown } from "./common/cards";
import { loadGhost, type GhostMarkup } from "./happiness/ghost";
import { GhostMotion } from "./happiness/motion";
import { readHappiness } from "./happiness/sensors";

const TAG = "spook-happiness-badge";

// A little over the icon of Home Assistant's own badges: he is a face, not
// an icon, and needs the room to show it.
const GHOST_SIZE = 24;

export interface HappinessBadgeConfig {
  type: string;
}

class SpookHappinessBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: HappinessBadgeConfig;

  @state() private _ghost?: GhostMarkup;

  private readonly _motion = new GhostMotion(this);

  private _drawn?: unknown[];

  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<HappinessBadgeConfig, "type"> {
    return {};
  }

  /** Nothing to pick. An empty form, so the editor says so. */
  public static getConfigForm() {
    return { schema: [] };
  }

  public setConfig(config: HappinessBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  public connectedCallback(): void {
    super.connectedCallback();

    if (!this._ghost) {
      loadGhost()
        .then((ghost) => {
          this._ghost = ghost;
        })
        .catch((error: unknown) => {
          console.error("Spook could not draw the ghost", error);
        });
    }
  }

  /** Skips an update that changes nothing, like the card does. */
  protected shouldUpdate(changed: PropertyValues<this>): boolean {
    if (!this.hass || changed.size !== 1 || !changed.has("hass")) {
      return true;
    }
    if (this.hass.language !== this._translationsLanguage) {
      return true;
    }

    const drawn = this._drawn;
    return !(
      drawn && this._drawnWith().every((value, index) => value === drawn[index])
    );
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      this._loadTranslations();
    }

    // Without any of the sensors there is nothing to show, outside the
    // editor, where it stays so it can be found.
    setShown(
      this,
      "badge",
      this.preview ||
        (this.hass !== undefined &&
          readHappiness(this.hass).status !== "missing"),
    );
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    this._drawn = this._drawnWith();

    const hass = this.hass;
    const reading = readHappiness(hass);
    const number =
      reading.status === "known" && reading.happiness
        ? hass.formatEntityState(reading.happiness)
        : undefined;
    const mood =
      reading.status === "known" && reading.mood
        ? hass.formatEntityState(reading.mood)
        : undefined;
    // Nothing counts in this home: neither a number nor a mood to say.
    const unscored =
      reading.status === "known" && !number && !mood
        ? localize(hass, "happiness_card.no_score")
        : undefined;
    const label =
      reading.status === "known"
        ? [localize(hass, "happiness_card.name"), number, mood, unscored]
            .filter(Boolean)
            .join(", ")
        : localize(
            hass,
            reading.status === "looking"
              ? "happiness_card.looking"
              : "happiness_card.missing",
          );

    return html`
      <div
        class="badge ${number ? "" : "ghost-only"}"
        role="button"
        tabindex="0"
        aria-label=${label}
        title=${label}
        @click=${this._moreInfo}
        @keydown=${this._keydown}
        @pointerenter=${this._motion.replay}
      >
        <span class="ghost"
          >${
            this._ghost
              ? unsafeHTML(
                  this._ghost(
                    reading.face,
                    GHOST_SIZE,
                    !hass.themes.darkMode,
                    true,
                  ),
                )
              : nothing
          }</span
        >
        ${number ? html`<span class="content">${number}</span>` : nothing}
      </div>
    `;
  }

  private readonly _moreInfo = (): void => {
    if (this.preview || !this.hass) {
      return;
    }

    const reading = readHappiness(this.hass);
    const target = reading.moreInfo;
    if (!target) {
      return;
    }

    fireTapAction(this, {
      entity: target.entity_id,
      tap_action: { action: "more-info" },
    });
  };

  private readonly _keydown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      this._moreInfo();
    }
  };

  private _loadTranslations(): void {
    const hass = this.hass!;
    if (hass.language === this._translationsLanguage) {
      return;
    }

    this._translationsLanguage = hass.language;
    const language = hass.language;
    loadTranslations(hass).catch((error: unknown) => {
      console.error("Spook could not load its strings", error);

      // Asked again on the next update, rather than never.
      if (this._translationsLanguage === language) {
        this._translationsLanguage = undefined;
      }
    });
  }

  private _drawnWith(): unknown[] {
    const hass = this.hass!;
    const reading = readHappiness(hass);
    return [
      reading.status,
      reading.happiness,
      reading.mood,
      hass.localize,
      // A new one for another number or date format, same language.
      hass.formatEntityState,
      hass.language,
      hass.themes.darkMode,
    ];
  }

  // Drawn like Home Assistant's own badges, from the same variables.
  static styles = css`
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    .badge {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: var(--ha-space-2, 8px);
      height: var(--ha-badge-size, 36px);
      min-width: var(--ha-badge-size, 36px);
      padding: 0 12px 0 8px;
      box-sizing: border-box;
      border-radius: var(
        --ha-badge-border-radius,
        calc(var(--ha-badge-size, 36px) / 2)
      );
      background: var(
        --ha-card-background,
        var(--card-background-color, white)
      );
      backdrop-filter: var(--ha-card-backdrop-filter, none);
      border-width: var(--ha-card-border-width, 1px);
      border-style: solid;
      border-color: var(--ha-card-border-color, var(--divider-color, #e0e0e0));
      box-shadow: var(--ha-card-box-shadow, none);
      cursor: pointer;
      outline: none;
    }
    .badge.ghost-only {
      padding: 0;
    }
    .badge:focus-visible {
      box-shadow: 0 0 0 2px var(--primary-color);
    }
    .ghost {
      flex: none;
      display: inline-flex;
      width: ${GHOST_SIZE}px;
      height: ${GHOST_SIZE}px;
    }
    .content {
      color: var(--primary-text-color);
      font-size: var(--ha-badge-font-size, var(--ha-font-size-s, 12px));
      font-weight: var(--ha-font-weight-medium, 500);
      line-height: var(--ha-line-height-condensed, 1.2);
      letter-spacing: 0.1px;
      white-space: nowrap;
    }
  `;
}

export default defineBadge({
  tag: TAG,
  element: SpookHappinessBadge,
  name: "Happiness (Spook)",
  description:
    "Spook's happiness with the home: the ghost in his mood, and the number.",
  preview: true,
  documentationURL: "https://spook.boo/happiness-card#the-happiness-badge",
});
