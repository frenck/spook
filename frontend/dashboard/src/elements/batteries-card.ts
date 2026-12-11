/**
 * Batteries: every battery in the house that needs attention, lowest first.
 *
 * One row per device: its name, its level, a battery icon that follows the
 * level, and its area. Selecting a row opens more info. With nothing to
 * show, the card is not there at all, unless it is asked to stay and say so.
 *
 * Home Assistant's own Maintenance view decides what a battery is, what is
 * low and what charges, and this card decides it the same way. What it adds
 * is the threshold, one row per device, Spook's list and label, phones left
 * out, and batteries that went silent. See `batteries/batteries.ts` for how.
 *
 * Nothing on it needs admin rights. Everybody in the house sees the same
 * batteries, the ones they may read.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { timeAgo } from "@spook/shared/time";
import { defineCard } from "../registration";
import {
  BatteryReader,
  DEFAULT_THRESHOLD,
  batteryColour,
  batteryIcon,
  type BatteryRow,
  type HomeBatteries,
} from "./batteries/batteries";
import {
  watchSpookBatteries,
  type CountedBatteries,
  type WatchStatus,
} from "./batteries/counted";
import { batteryLevel, checkThreshold } from "./batteries/format";
import { watchSpookLowBatteryLevel } from "./batteries/level";
import { fireTapAction, setShown } from "./common/cards";
import { areaWorthSaying } from "./common/devices";
import type { ghostMarkup } from "./common/ghost";

const TAG = "spook-batteries-card";

type GhostMarkup = typeof ghostMarkup;

export interface BatteriesCardConfig {
  type: string;
  /** Above the list, like on Home Assistant's own cards. None by default. */
  title?: string;
  /**
   * Low at or under this percentage. Without it, the level set in Spook's
   * panel, which Spook's happiness goes by too: 20 unless somebody set
   * another.
   */
  threshold?: number;
  /** At most this many, and how many more. All of them by default. */
  max_batteries?: number;
  /** Stay, with the ghost, when every battery is fine. Gone by default. */
  show_empty?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

class SpookBatteriesCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the card keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: BatteriesCardConfig;

  @state() private _counted: CountedBatteries = new Set();

  @state() private _countedStatus: WatchStatus = "waiting";

  @state() private _lowBatteryLevel = DEFAULT_THRESHOLD;

  @state() private _homeBatteries?: HomeBatteries;

  @state() private _levelStatus: WatchStatus = "waiting";

  // What draws the ghost, once its chunk is in. Empty while it loads.
  @state() private _ghost?: GhostMarkup | null;

  // Woken when the next battery goes silent: no state changes for that.
  @state() private _tick = 0;

  private readonly _reader = new BatteryReader();

  private _stopWatching?: () => void;

  private _stopWatchingLevel?: () => void;

  private _silenceTimer?: ReturnType<typeof setTimeout>;

  private _silenceAt?: number;

  // What the card was last drawn with, so an update that changes none of
  // it is skipped: a state change of a lamp is not a reason to draw.
  private _drawn?: unknown[];

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<BatteriesCardConfig, "type"> {
    return { max_batteries: 5 };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `batteries_card.editor.${schema.name}.${part}`;

    return {
      schema: [
        { name: "title", selector: { text: {} } },
        {
          name: "threshold",
          selector: {
            number: {
              min: 1,
              max: 100,
              mode: "box",
              unit_of_measurement: "%",
            },
          },
        },
        {
          name: "max_batteries",
          selector: { number: { min: 1, max: 50, mode: "box" } },
        },
        { name: "show_empty", selector: { boolean: {} } },
      ],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))) || undefined,
    };
  }

  public setConfig(config: BatteriesCardConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    checkThreshold(config.threshold);
    if (
      config.max_batteries !== undefined &&
      !(Number.isInteger(config.max_batteries) && config.max_batteries > 0)
    ) {
      throw new Error("max_batteries is a whole number, 1 or more");
    }
    this._config = config;
  }

  public getCardSize(): number {
    return 1 + Math.max(1, this._shown().length);
  }

  /** In a section: the whole width, as high as the list is. */
  public getGridOptions() {
    return { columns: 12, rows: "auto", min_columns: 6 };
  }

  public connectedCallback(): void {
    super.connectedCallback();
    this._watch();

    // Put back on the page, after its timer was cleared. An update that
    // changes nothing is skipped, so it would not come back by itself.
    this._scheduleSilence();
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopWatching?.();
    this._stopWatching = undefined;
    this._stopWatchingLevel?.();
    this._stopWatchingLevel = undefined;
    clearTimeout(this._silenceTimer);
    this._silenceTimer = undefined;
    this._silenceAt = undefined;
  }

  /**
   * Skips an update that changes nothing on the card. Home Assistant hands
   * out a new `hass` on every state change in the house, and the rows only
   * change with a battery, a registry or the batteries that count.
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

    return !this._sameAsDrawn();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      // The first `hass` arrives after the section put this on the page.
      this._watch();

      if (this.hass.language !== this._translationsLanguage) {
        this._translationsLanguage = this.hass.language;
        const language = this.hass.language;
        loadTranslations(this.hass).catch((error: unknown) => {
          console.error("Spook could not load its strings", error);

          // Asked again on the next update, rather than never.
          if (this._translationsLanguage === language) {
            this._translationsLanguage = undefined;
          }
        });
      }
    }

    if (this._wantsGhost() && this._ghost === undefined) {
      this._loadGhost();
    }

    this._updateShown();
    this._scheduleSilence();
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    this._drawn = this._drawnWith();

    const rows = this._rows();
    const shown = this._shown();
    const more = rows.length - shown.length;
    const known = this._known();

    return html`
      <ha-card
        .header=${this._config.title || undefined}
        ?inert=${this.preview}
      >
        ${
          shown.length
            ? html`<ul>
                ${shown.map((row) => this._row(row))}
              </ul>`
            : nothing
        }
        ${
          more > 0
            ? html`<p class="more">
                ${localize(this.hass, "batteries_card.more", { count: more })}
              </p>`
            : nothing
        }
        ${!rows.length && (known || this.preview) ? this._empty() : nothing}
      </ha-card>
    `;
  }

  private _row(row: BatteryRow) {
    const hass = this.hass!;
    const status = row.silentSince
      ? localize(hass, "batteries_card.silent")
      : row.level === undefined
        ? localize(hass, "batteries_card.low")
        : batteryLevel(hass, row.level);
    const area = areaWorthSaying(row.name, row.area);
    const lastHeard = row.silentSince
      ? localize(hass, "batteries_card.last_heard", {
          time: timeAgo(row.silentSince, hass.language),
        })
      : undefined;
    const details = [lastHeard, area].filter(Boolean).join(" · ");

    return html`
      <li>
        <button
          type="button"
          class="battery"
          @click=${() => this._moreInfo(row)}
        >
          <span class="icon" style="color: ${batteryColour(row)}">
            <ha-icon .icon=${batteryIcon(row)}></ha-icon>
          </span>
          <span class="info">
            <span class="name">${row.name}</span>
            ${details ? html`<span class="details">${details}</span>` : nothing}
          </span>
          <span class="level ${row.silentSince ? "silent" : ""}"
            >${status}</span
          >
        </button>
      </li>
    `;
  }

  /** Every battery fine, on a card asked to stay, or one being edited. */
  private _empty() {
    if (!this._wantsGhost()) {
      return nothing;
    }

    return html`
      <div class="empty">
        ${
          this._ghost
            ? html`<span class="ghost"
                >${unsafeHTML(
                  this._ghost("happy", 56, !this.hass!.themes.darkMode),
                )}</span
              >`
            : nothing
        }
        <p>${localize(this.hass!, "batteries_card.empty")}</p>
      </div>
    `;
  }

  private _moreInfo(row: BatteryRow): void {
    // A preview shows the rows, and does nothing when they are pressed.
    if (this.preview) {
      return;
    }

    fireTapAction(this, {
      entity: row.entityId,
      tap_action: { action: "more-info" },
    });
  }

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchSpookBatteries(this.hass, (counted, status) => {
      this._counted = counted;
      this._countedStatus = status;
    });
    this._stopWatchingLevel = watchSpookLowBatteryLevel(
      this.hass,
      (level, status, homeBatteries) => {
        this._lowBatteryLevel = level;
        this._levelStatus = status;
        this._homeBatteries = homeBatteries;
      },
    );
  }

  /**
   * Whether Spook said which batteries count, and where a battery is low.
   * Before that, a row could be left out, or come in, a moment later. A
   * card with its own threshold waits too: the home batteries, never low,
   * come with the level.
   */
  private _known(): boolean {
    return this._countedStatus === "known" && this._levelStatus === "known";
  }

  /**
   * A battery that is unavailable goes silent a day later, and its "last
   * heard" ages, with no state change to tell. So the card wakes itself.
   */
  private _scheduleSilence(): void {
    // Read first: with nothing else asking for the rows, like a card that
    // stays anyway, or a preview, the reader would answer from before.
    this._rows();

    // Nothing is read while Spook's word is awaited, so what the reader
    // says then is from before: a moment that may have passed already.
    const at = this._known() ? this._reader.nextWake(Date.now()) : undefined;
    if (at === this._silenceAt) {
      return;
    }

    clearTimeout(this._silenceTimer);
    this._silenceTimer = undefined;
    this._silenceAt = at;

    if (at !== undefined) {
      this._silenceTimer = setTimeout(
        () => {
          this._silenceAt = undefined;
          this._tick++;
        },
        Math.max(0, at - Date.now()),
      );
    }
  }

  private _drawnWith(): unknown[] {
    const hass = this.hass!;
    return [this._rows(), hass.localize, hass.language, hass.themes.darkMode];
  }

  private _sameAsDrawn(): boolean {
    const drawn = this._drawn;
    const now = this._drawnWith();
    return (
      Boolean(drawn) && now.every((value, index) => value === drawn![index])
    );
  }

  private _wantsGhost(): boolean {
    return Boolean(this._config?.show_empty || this.preview);
  }

  private _loadGhost(): void {
    this._ghost = null;
    import("./common/ghost")
      .then(({ ghostMarkup }) => {
        this._ghost = ghostMarkup;
      })
      .catch((error: unknown) => {
        console.error("Spook could not draw the ghost", error);
      });
  }

  /**
   * Shown with something to show. Not before Spook said which batteries
   * count: a row that is left out a moment later is a row that flashed up.
   */
  private _updateShown(): void {
    const known = this._known();
    const shown =
      this.preview ||
      (known && (Boolean(this._config?.show_empty) || this._rows().length > 0));

    setShown(this, "card", shown);
  }

  private _rows(): BatteryRow[] {
    if (!this.hass || !this._known()) {
      return [];
    }

    return this._reader.rows(this.hass, {
      counted: this._counted,
      threshold: this._config?.threshold ?? this._lowBatteryLevel,
      homeBatteries: this._homeBatteries,
      now: Date.now(),
    });
  }

  private _shown(): BatteryRow[] {
    const rows = this._rows();
    const max = this._config?.max_batteries;
    return max ? rows.slice(0, max) : rows;
  }

  static styles = css`
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    ha-card {
      height: 100%;
      overflow: hidden;
    }
    ul {
      margin: 0;
      padding: 8px 0;
      list-style: none;
    }
    li {
      padding: 0 8px;
    }
    .battery {
      width: 100%;
      margin: 0;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px;
      border: none;
      border-radius: var(--ha-border-radius-md, 8px);
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
      outline: none;
      -webkit-tap-highlight-color: transparent;
    }
    .battery:hover .name,
    .battery:focus-visible .name {
      text-decoration: underline;
    }
    .battery:focus-visible {
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }
    /* Drawn like the icon of a tile: the colour of the level, faint,
       behind it. The colours Home Assistant gives a battery. */
    .icon {
      position: relative;
      flex: none;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      border-radius: 50%;
      overflow: hidden;
      --mdc-icon-size: 20px;
    }
    .icon::before {
      content: "";
      position: absolute;
      inset: 0;
      background-color: currentColor;
      opacity: 0.2;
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
      overflow-wrap: anywhere;
    }
    .details {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .level {
      flex: none;
      color: var(--primary-text-color);
      font-size: var(--ha-font-size-m, 14px);
      font-variant-numeric: tabular-nums;
    }
    .level.silent {
      color: var(--secondary-text-color);
    }
    .more {
      margin: 0;
      padding: 0 16px 16px 64px;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
    }
    .empty {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 16px;
      color: var(--secondary-text-color);
    }
    .empty p {
      margin: 0;
    }
    .ghost {
      flex: none;
      display: inline-flex;
      width: 56px;
      height: 56px;
    }
  `;
}

export default defineCard({
  tag: TAG,
  element: SpookBatteriesCard,
  name: "Batteries (Spook)",
  description:
    "Every battery that needs attention, lowest first, with your own threshold. Gone when all are fine.",
  preview: true,
  documentationURL: "https://spook.boo/batteries-card",
});
