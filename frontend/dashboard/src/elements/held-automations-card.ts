/**
 * Held automations: which automations Spook has on hold, and until when.
 *
 * One row per automation that Spook snoozed (off until a time) or turned on
 * for a while (on until a time), the one that comes back soonest first, in
 * the words of the automation actions feature: "Back at 14:30". Each row
 * ends its hold on request, and selecting the automation opens its more
 * info dialog. With nothing on hold, the card is not there at all, unless
 * it is asked to stay and say so.
 *
 * Everybody who sees an automation on the card gets the button. Spook only
 * sends a user the automations they may read, and Home Assistant hands the
 * frontend nothing to tell who may control one: the groups a person can be
 * put in from Settings all may. Somebody who may not gets Home Assistant's
 * own toast saying so, the same as at the automation's toggle.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { HeldAutomations } from "@spook/shared/websocket/held-automations-subscribe";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineCard } from "../registration";
import {
  watchHeldAutomations,
  type HeldStatus,
} from "./automation-actions/held-automations";
import { formatUntil } from "./automation-actions/until";
import { fireTapAction, setShown } from "./common/cards";
import type { ghostMarkup } from "./common/ghost";
import {
  ICON_SNOOZE,
  ICON_TURN_ON_FOR,
  endHold,
  heldRows,
  type HeldRow,
} from "./held-automations/held";

const TAG = "spook-held-automations-card";

type GhostMarkup = typeof ghostMarkup;

export interface HeldAutomationsCardConfig {
  type: string;
  /** Above the list, like on Home Assistant's own cards. None by default. */
  title?: string;
  /** Stay, with the ghost, when nothing is on hold. Gone by default. */
  show_empty?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

class SpookHeldAutomationsCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the card keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: HeldAutomationsCardConfig;

  // Every automation Spook holds, from the one subscription the page shares.
  @state() private _held: HeldAutomations = {};

  @state() private _status: HeldStatus = "waiting";

  // The holds being ended right now, so a second press does nothing.
  @state() private _ending = new Set<string>();

  // What draws the ghost, once its chunk is in. Empty while it loads.
  @state() private _ghost?: GhostMarkup | null;

  private _stopWatching?: () => void;

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<HeldAutomationsCardConfig, "type"> {
    return {};
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `held_automations_card.editor.${schema.name}.${part}`;

    return {
      schema: [
        { name: "title", selector: { text: {} } },
        { name: "show_empty", selector: { boolean: {} } },
      ],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))) || undefined,
    };
  }

  public setConfig(config: HeldAutomationsCardConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  public getCardSize(): number {
    return 1 + Math.max(1, this._rows().length);
  }

  /** In a section: the whole width, as high as the list is. */
  public getGridOptions() {
    return { columns: 12, rows: "auto", min_columns: 6 };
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
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const rows = this._rows();

    return html`
      <ha-card
        .header=${this._config.title || undefined}
        ?inert=${this.preview}
      >
        ${
          this._status === "refused"
            ? html`<p class="problem">
                ${localize(this.hass, "held_automations_card.failed")}
              </p>`
            : nothing
        }
        ${
          rows.length
            ? html`<ul>
                ${rows.map((row) => this._row(row))}
              </ul>`
            : nothing
        }
        ${
          !rows.length && (this._status === "known" || this.preview)
            ? this._empty()
            : nothing
        }
      </ha-card>
    `;
  }

  private _row(row: HeldRow) {
    const hass = this.hass!;
    const snoozed = row.state === "off";
    const until = localize(
      hass,
      `automation_actions_feature.${snoozed ? "back_at" : "on_until"}`,
      { time: formatUntil(hass, new Date(row.until)) },
    );
    const end = localize(
      hass,
      `held_automations_card.${snoozed ? "wake" : "turn_off"}`,
    );

    return html`
      <li>
        <button
          type="button"
          class="automation"
          @click=${() => this._moreInfo(row)}
        >
          <span class="icon ${row.state}">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              ${svg`<path d=${snoozed ? ICON_SNOOZE : ICON_TURN_ON_FOR}></path>`}
            </svg>
          </span>
          <span class="info">
            <span class="name">${row.name}</span>
            <time class="until" datetime=${row.until}>${until}</time>
          </span>
        </button>
        <button
          type="button"
          class="end"
          aria-label=${`${end}: ${row.name}`}
          ?disabled=${this._ending.has(row.entityId)}
          @click=${() => this._end(row)}
        >
          ${end}
        </button>
      </li>
    `;
  }

  /** Nothing on hold, on a card asked to stay, or one being edited. */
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
                  this._ghost("content", 56, !this.hass!.themes.darkMode),
                )}</span
              >`
            : nothing
        }
        <p>${localize(this.hass!, "held_automations_card.empty")}</p>
      </div>
    `;
  }

  private _moreInfo(row: HeldRow): void {
    // A preview shows the rows, and does nothing when they are pressed.
    if (this.preview) {
      return;
    }

    fireTapAction(this, {
      entity: row.entityId,
      tap_action: { action: "more-info" },
    });
  }

  private async _end(row: HeldRow): Promise<void> {
    // A preview shows the button, and pressing it there would end a hold.
    if (this.preview) {
      return;
    }

    this._ending = new Set(this._ending).add(row.entityId);

    try {
      await endHold(this.hass!, row);
    } catch {
      // Shown already, in Home Assistant's own toast.
    } finally {
      const ending = new Set(this._ending);
      ending.delete(row.entityId);
      this._ending = ending;
    }
  }

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchHeldAutomations(this.hass, (held, status) => {
      this._held = held;
      this._status = status;
    });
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
   * Shown with something to show. Not before Spook said what it holds, or
   * while it is away: nobody keeps a promise of "back at" then, and the
   * dashboard of a home with nothing on hold does not jump on every load.
   * Not even when asked to stay: "nothing on hold" is not known either, and
   * the card would be blank.
   */
  private _updateShown(): void {
    const shown =
      this.preview ||
      (Boolean(this._config?.show_empty) && this._status === "known") ||
      this._status === "refused" ||
      this._rows().length > 0;

    setShown(this, "card", shown);
  }

  private _rows(): HeldRow[] {
    return this.hass ? heldRows(this.hass, this._held) : [];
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
      display: flex;
      align-items: center;
      gap: 8px;
      padding-inline-end: 12px;
    }
    button {
      margin: 0;
      border: none;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
      outline: none;
      -webkit-tap-highlight-color: transparent;
    }
    .automation {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 4px 8px 16px;
      border-radius: var(--ha-border-radius-md, 8px);
    }
    .automation:hover .name,
    .automation:focus-visible .name {
      text-decoration: underline;
    }
    .automation:focus-visible {
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }
    /* Drawn like the icon of a tile: the colour of the state, faint,
       behind it. The same colours a tile gives an automation. */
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
    }
    .icon::before {
      content: "";
      position: absolute;
      inset: 0;
      background-color: currentColor;
      opacity: 0.2;
    }
    .icon.off {
      color: var(
        --state-automation-off-color,
        var(--state-automation-inactive-color, var(--state-inactive-color))
      );
    }
    .icon.on {
      color: var(
        --state-automation-on-color,
        var(--state-automation-active-color, var(--state-active-color))
      );
    }
    .icon svg {
      width: 20px;
      height: 20px;
      fill: currentColor;
    }
    .info {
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
    .until {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .end {
      flex: none;
      padding: 6px 10px;
      border-radius: var(--ha-border-radius-md, 8px);
      color: var(--primary-color);
      font-size: var(--ha-font-size-s, 12px);
      font-weight: var(--ha-font-weight-medium, 500);
    }
    .end:hover:not(:disabled) {
      background-color: var(--secondary-background-color);
    }
    .end:focus-visible {
      outline: 2px solid var(--primary-color);
    }
    .end:disabled {
      cursor: progress;
      color: var(--disabled-text-color);
    }
    .problem {
      margin: 0;
      padding: 16px;
      color: var(--error-color);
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
  element: SpookHeldAutomationsCard,
  name: "Held automations (Spook)",
  description:
    "Which automations are snoozed or on for a while, and when they come back. Gone when there are none.",
  preview: true,
  documentationURL: "https://spook.boo/held-automations-card",
});
