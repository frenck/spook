/**
 * Spook's happiness: how well the whole home is doing, on a dashboard.
 *
 * The ghost in his mood, the number, the mood in words, and the six lenses
 * with a number of their own. A lens with checks that fail says how many
 * there are to look at. No gauge: a low number is a list of things to do,
 * not a home in the red.
 *
 * Read from Spook's happiness sensors, found by what Spook made them, so a
 * renamed sensor still shows. Right after a start they have no number yet,
 * and the card says Spook is still getting to know the home.
 *
 * Selecting the number opens the more info dialog of the happiness sensor,
 * selecting a lens the one of that lens. Everybody can, administrator or
 * not: the sensors are there for everybody.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type {
  HassEntity,
  HomeAssistant,
  LocalizeFunc,
} from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineCard } from "../registration";
import { fireTapAction } from "./common/cards";
import { loadGhost, type GhostMarkup } from "./happiness/ghost";
import { GhostMotion } from "./happiness/motion";
import {
  lensName,
  readHappiness,
  type HappinessReading,
  type LensReading,
} from "./happiness/sensors";

const TAG = "spook-happiness-card";

const GHOST_SIZE = 72;

export interface HappinessCardConfig {
  type: string;
  /** Above the card, like on Home Assistant's own cards. None by default. */
  title?: string;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

class SpookHappinessCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  @state() private _config?: HappinessCardConfig;

  // What draws the ghost, once its chunk is in.
  @state() private _ghost?: GhostMarkup;

  private readonly _motion = new GhostMotion(this);

  private _drawn?: unknown[];

  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<HappinessCardConfig, "type"> {
    return {};
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `happiness_card.editor.${schema.name}.${part}`;

    return {
      schema: [{ name: "title", selector: { text: {} } }],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))) || undefined,
    };
  }

  public setConfig(config: HappinessCardConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  public getCardSize(): number {
    return 2 + (this.hass ? readHappiness(this.hass).lenses.length : 6);
  }

  /** In a section: half the width at least, as high as the lenses are. */
  public getGridOptions() {
    return { columns: 12, rows: "auto", min_columns: 6 };
  }

  public connectedCallback(): void {
    super.connectedCallback();

    // Loaded before there is anything to show, so the ghost is there with
    // the first number. His place is kept while he loads.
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

  /**
   * Skips an update that changes nothing on the card: the house changes
   * all day, Spook's happiness far less often.
   */
  protected shouldUpdate(changed: PropertyValues<this>): boolean {
    if (!this.hass || changed.size !== 1 || !changed.has("hass")) {
      return true;
    }

    // Strings not loaded for this language, or a load that failed: the
    // update goes through, so the next one is asked for.
    if (this.hass.language !== this._translationsLanguage) {
      return true;
    }

    const drawn = this._drawn;
    const now = this._drawnWith();
    return !(
      drawn &&
      drawn.length === now.length &&
      now.every((value, index) => value === drawn[index])
    );
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      this._loadTranslations();
    }
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    this._drawn = this._drawnWith();
    const reading = readHappiness(this.hass);

    return html`
      <ha-card
        class=${this._config.title ? "titled" : ""}
        .header=${this._config.title || undefined}
      >
        ${
          reading.status === "known"
            ? this._known(reading)
            : this._waiting(reading)
        }
      </ha-card>
    `;
  }

  /** Spook has looked: a number, a mood, or the word that there is none. */
  private _known(reading: HappinessReading) {
    const hass = this.hass!;
    const number = reading.happiness
      ? hass.formatEntityState(reading.happiness)
      : undefined;
    // Nothing counts in this home: no number, and no mood to go by.
    const mood = reading.mood
      ? hass.formatEntityState(reading.mood)
      : number
        ? ""
        : localize(hass, "happiness_card.no_score");

    return html`
      <button
        type="button"
        class="summary"
        aria-label=${[localize(hass, "happiness_card.name"), number, mood]
          .filter(Boolean)
          .join(", ")}
        @click=${this._summarySelected}
      >
        ${this._ghostOf(reading)}
        <span class="words" aria-hidden="true">
          ${number ? html`<span class="number">${number}</span>` : nothing}
          ${mood ? html`<span class="mood">${mood}</span>` : nothing}
        </span>
      </button>
      ${
        reading.lenses.length
          ? html`<ul>
              ${reading.lenses.map((row) => this._lens(row))}
            </ul>`
          : nothing
      }
    `;
  }

  private _lens(row: LensReading) {
    const hass = this.hass!;
    const icon = row.stateObj.attributes.icon;
    const score =
      row.score === undefined
        ? localize(hass, "happiness_card.no_score")
        : hass.formatEntityState(row.stateObj);
    const toLookAt = row.failed
      ? localize(hass, "happiness_card.to_look_at", { count: row.failed })
      : "";

    return html`
      <li>
        <button
          type="button"
          class="lens-row"
          @click=${() => this._moreInfo(row.stateObj)}
        >
          <ha-icon
            class="icon"
            .icon=${typeof icon === "string" ? icon : "mdi:ghost"}
          ></ha-icon>
          <span class="info">
            <span class="name">${lensName(hass, row)}</span>
            ${toLookAt ? html`<span class="meta">${toLookAt}</span>` : nothing}
          </span>
          <span class="score ${row.score === undefined ? "none" : ""}"
            >${score}</span
          >
        </button>
      </li>
    `;
  }

  /**
   * Still looking after a start, or no sensors at all. Still looking, the
   * happiness sensor is there, and selecting it opens its history.
   */
  private _waiting(reading: HappinessReading) {
    const looking = reading.status === "looking";
    const words = localize(
      this.hass!,
      looking ? "happiness_card.looking" : "happiness_card.missing",
    );
    const content = html`
      ${this._ghostOf(reading)}
      <span class="words">${words}</span>
    `;

    return looking && reading.moreInfo
      ? html`<button
          type="button"
          class="summary waiting"
          @click=${this._summarySelected}
        >
          ${content}
        </button>`
      : html`<div class="summary waiting">${content}</div>`;
  }

  /** His place is there from the start, so nothing moves when he comes. */
  private _ghostOf(reading: HappinessReading) {
    return html`<span class="ghost" @pointerenter=${this._motion.replay}
      >${
        this._ghost
          ? unsafeHTML(
              this._ghost(
                reading.face,
                GHOST_SIZE,
                !this.hass!.themes.darkMode,
              ),
            )
          : nothing
      }</span
    >`;
  }

  /**
   * Looked up when selected, not when drawn: the sensor it opens can change
   * without anything on the card changing, like when one is disabled.
   */
  private readonly _summarySelected = (): void => {
    this._moreInfo(readHappiness(this.hass!).moreInfo);
  };

  private _moreInfo(stateObj: HassEntity | undefined): void {
    // A preview shows the card, and does nothing when it is pressed.
    if (this.preview || !stateObj) {
      return;
    }

    fireTapAction(this, {
      entity: stateObj.entity_id,
      tap_action: { action: "more-info" },
    });
  }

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
      ...reading.lenses.map((row) => row.stateObj),
      hass.localize,
      // A new one for another number or date format, same language.
      hass.formatEntityState,
      hass.language,
      hass.themes.darkMode,
    ];
  }

  static styles = css`
    :host {
      display: block;
    }
    ha-card {
      height: 100%;
      overflow: hidden;
    }
    button {
      margin: 0;
      border: none;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    button:focus-visible {
      outline: none;
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }
    .summary {
      display: flex;
      align-items: center;
      gap: 16px;
      width: 100%;
      box-sizing: border-box;
      padding: 16px;
      border-radius: var(--ha-card-border-radius, 12px);
    }
    /* The title has room enough under it already. */
    .titled .summary {
      padding-top: 0;
    }
    .ghost {
      flex: none;
      display: inline-flex;
      width: ${GHOST_SIZE}px;
      height: ${GHOST_SIZE}px;
    }
    .words {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
      margin: 0;
    }
    .number {
      color: var(--primary-text-color);
      font-size: var(--ha-font-size-3xl, 28px);
      font-weight: var(--ha-font-weight-medium, 500);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .mood {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-l, 16px);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .waiting .words {
      color: var(--secondary-text-color);
    }
    ul {
      margin: 0;
      padding: 0 0 8px;
      list-style: none;
    }
    .lens-row {
      display: flex;
      align-items: center;
      gap: 12px;
      width: 100%;
      box-sizing: border-box;
      padding: 8px 16px;
    }
    .lens-row:hover .name {
      text-decoration: underline;
    }
    .icon {
      --mdc-icon-size: 20px;
      flex: none;
      color: var(--state-icon-color, var(--secondary-text-color));
    }
    .info {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .name {
      color: var(--primary-text-color);
      font-size: var(--ha-font-size-m, 14px);
      font-weight: var(--ha-font-weight-medium, 500);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .meta {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .score {
      flex: none;
      color: var(--primary-text-color);
      font-size: var(--ha-font-size-m, 14px);
      font-variant-numeric: tabular-nums;
    }
    .score.none {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
    }
  `;
}

export default defineCard({
  tag: TAG,
  element: SpookHappinessCard,
  name: "Happiness (Spook)",
  description:
    "How well the whole home is doing: the ghost in his mood, the number, and the six lenses with what there is to look at.",
  preview: true,
  documentationURL: "https://spook.boo/happiness-card",
});
