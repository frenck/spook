/**
 * Unavailable devices: the devices that dropped off, longest gone first.
 *
 * One row per device: its name, its area, its integration and since when it
 * is gone. A hub that went takes the devices behind it along on its row, and
 * an integration with every device gone is one row, not one per device.
 * With nothing to show, the card is not there at all, unless it is asked to
 * stay and say so.
 *
 * Spook decides what is gone, in the backend, see
 * `unavailable-devices/devices.ts` for why. The card decides how long a
 * device has to be gone before it is a row: a day, unless it is told
 * otherwise.
 *
 * An administrator selects a row to open the device, where Spook's label
 * goes on for a device that is off on purpose. A user without admin rights
 * sees the same list, and has nothing to press: the device page is not
 * theirs to open.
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
import type { SpookUnavailableDevices } from "@spook/shared/websocket/unavailable-devices-subscribe";
import { defineCard } from "../registration";
import { fireTapAction, isPlainClick, setShown } from "./common/cards";
import type { ghostMarkup } from "./common/ghost";
import {
  DEFAULT_UNAVAILABLE_FOR,
  checkUnavailableFor,
  domainsOf,
  nextWake,
  toMilliseconds,
  unavailableRows,
  type UnavailableRow,
} from "./unavailable-devices/devices";
import {
  watchUnavailableDevices,
  type DevicesStatus,
} from "./unavailable-devices/subscription";

const TAG = "spook-unavailable-devices-card";

type GhostMarkup = typeof ghostMarkup;

export interface UnavailableDevicesCardConfig {
  type: string;
  /** Above the list, like on Home Assistant's own cards. None by default. */
  title?: string;
  /** Gone at least this long before it is a row. A day by default. */
  unavailable_for?: unknown;
  /** At most this many, and how many more. All of them by default. */
  max_devices?: number;
  /** Stay, with the ghost, when nothing dropped off. Gone by default. */
  show_empty?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

class SpookUnavailableDevicesCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the card keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: UnavailableDevicesCardConfig;

  @state() private _data?: SpookUnavailableDevices;

  @state() private _status: DevicesStatus = "waiting";

  // What draws the ghost, once its chunk is in. Empty while it loads.
  @state() private _ghost?: GhostMarkup | null;

  // Woken when the next device has been gone long enough, and hourly.
  @state() private _tick = 0;

  private _stopWatching?: () => void;

  private _wakeTimer?: ReturnType<typeof setTimeout>;

  /**
   * The time of this update. Whether the card is shown, its rows and
   * when it wakes are decided at one moment, or a device that counts in
   * between hides it until the next full hour.
   */
  private _now = Date.now();

  private _wakeAt?: number;

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  // The integrations whose names were asked for, so each is asked once.
  private _titlesFor = new Set<string>();

  public static getStubConfig(): Omit<UnavailableDevicesCardConfig, "type"> {
    return { max_devices: 5 };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `unavailable_devices_card.editor.${schema.name}.${part}`;

    return {
      schema: [
        { name: "title", selector: { text: {} } },
        { name: "unavailable_for", selector: { duration: {} } },
        {
          name: "max_devices",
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

  public setConfig(config: UnavailableDevicesCardConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    checkUnavailableFor(config.unavailable_for);
    if (
      config.max_devices !== undefined &&
      !(Number.isInteger(config.max_devices) && config.max_devices > 0)
    ) {
      throw new Error("max_devices is a whole number, 1 or more");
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
    // Back on the page: time went by while it was away, and a device may
    // have been gone long enough since. The update looks again, and sets
    // the wake.
    this.requestUpdate();
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopWatching?.();
    this._stopWatching = undefined;
    clearTimeout(this._wakeTimer);
    this._wakeTimer = undefined;
    this._wakeAt = undefined;
  }

  /**
   * Skips an update for a state change in the house. The rows change with
   * what Spook sends, the registries, the language and the time, and none
   * of those is a state.
   */
  protected shouldUpdate(changed: PropertyValues<this>): boolean {
    const before = changed.get("hass") as HomeAssistant | undefined;
    if (!this.hass || !before || changed.size !== 1) {
      return true;
    }

    // Strings not loaded for this language, or a load that failed: the
    // update goes through, so the next one is asked for.
    if (this.hass.language !== this._translationsLanguage) {
      return true;
    }

    return (
      before.devices !== this.hass.devices ||
      before.areas !== this.hass.areas ||
      before.localize !== this.hass.localize ||
      before.themes.darkMode !== this.hass.themes.darkMode ||
      before.user?.is_admin !== this.hass.user?.is_admin
    );
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    this._now = Date.now();

    if (changed.has("hass") && this.hass) {
      // The first `hass` arrives after the section put this on the page.
      this._watch();
      this._loadStrings();
    }

    if (this._wantsGhost() && this._ghost === undefined) {
      this._loadGhost();
    }

    this._updateShown();
    this._scheduleWake();
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const rows = this._rows();
    const shown = this._shown();
    const more = rows.length - shown.length;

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
                ${localize(this.hass, "unavailable_devices_card.more", {
                  count: more,
                })}
              </p>`
            : nothing
        }
        ${rows.length ? this._hint() : nothing}
        ${this._status === "refused" ? this._failed() : nothing}
        ${
          !rows.length && (this._status === "known" || this.preview)
            ? this._empty()
            : nothing
        }
      </ha-card>
    `;
  }

  private _row(row: UnavailableRow) {
    const hass = this.hass!;
    const together =
      row.kind === "integration"
        ? localize(hass, "unavailable_devices_card.whole_integration", {
            count: row.count,
          })
        : row.count
          ? localize(hass, "unavailable_devices_card.behind", {
              count: row.count,
            })
          : undefined;
    const details = [
      row.kind === "device" ? row.integration : undefined,
      row.area,
      together,
    ]
      .filter(Boolean)
      .join(" · ");
    const gone = localize(hass, "unavailable_devices_card.gone", {
      time: timeAgo(row.since, hass.language),
    });

    const content = html`
      <span class="icon">
        <ha-icon
          .icon=${row.kind === "integration" ? "mdi:puzzle-outline" : "mdi:lan-disconnect"}
        ></ha-icon>
      </span>
      <span class="info">
        <span class="name">${row.name}</span>
        ${details ? html`<span class="details">${details}</span>` : nothing}
      </span>
      <span class="gone">${gone}</span>
    `;

    // The device page is Settings, which a user without admin rights
    // cannot open.
    if (!hass.user?.is_admin) {
      return html`<li><div class="device">${content}</div></li>`;
    }

    return html`
      <li>
        <a
          class="device"
          href=${row.path}
          @click=${(event: MouseEvent) => this._open(event, row)}
          >${content}</a
        >
      </li>
    `;
  }

  /**
   * How to say a device is off on purpose: Spook's label, by its name in
   * this home. For who can put it on.
   */
  private _hint() {
    const label = this._data?.label;
    if (!this.hass!.user?.is_admin || !label) {
      return nothing;
    }

    return html`<p class="hint">
      ${localize(this.hass!, "unavailable_devices_card.off_on_purpose", {
        label: label.name,
      })}
    </p>`;
  }

  private _failed() {
    return html`<p class="failed">
      ${localize(this.hass!, "unavailable_devices_card.failed")}
    </p>`;
  }

  /** Nothing dropped off, on a card asked to stay, or one being edited. */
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
        <p>${localize(this.hass!, "unavailable_devices_card.empty")}</p>
      </div>
    `;
  }

  private _open(event: MouseEvent, row: UnavailableRow): void {
    // A preview shows the rows, and does nothing when they are pressed.
    if (this.preview) {
      event.preventDefault();
      return;
    }
    // A new tab, or a new window: the link does that by itself.
    if (!isPlainClick(event)) {
      return;
    }

    event.preventDefault();
    fireTapAction(this, {
      tap_action: { action: "navigate", navigation_path: row.path },
    });
  }

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchUnavailableDevices(this.hass, (data, status) => {
      this._data = data;
      this._status = status;
      this._loadTitles();
    });
  }

  private _loadStrings(): void {
    const hass = this.hass!;
    if (hass.language === this._translationsLanguage) {
      return;
    }

    this._translationsLanguage = hass.language;
    // Names of integrations come in the language too.
    this._titlesFor.clear();
    this._loadTitles();
    const language = hass.language;
    loadTranslations(hass).catch((error: unknown) => {
      console.error("Spook could not load its strings", error);

      // Asked again on the next update, rather than never.
      if (this._translationsLanguage === language) {
        this._translationsLanguage = undefined;
      }
    });
  }

  /** The names of the integrations on the card, once each. */
  private _loadTitles(): void {
    if (!this.hass || !this._data) {
      return;
    }

    const domains = domainsOf(this._data).filter(
      (domain) => !this._titlesFor.has(domain),
    );
    if (!domains.length) {
      return;
    }

    for (const domain of domains) {
      this._titlesFor.add(domain);
    }
    this.hass.loadBackendTranslation("title", domains).catch(() => {
      // The domain stands in for the name. Asked again with the language.
      for (const domain of domains) {
        this._titlesFor.delete(domain);
      }
    });
  }

  /**
   * A device becomes a row once it is gone long enough, and its "gone"
   * ages, with nothing new from Spook to tell. So the card wakes itself.
   */
  private _scheduleWake(): void {
    // A promise that resolves after the card left the page can still
    // update it. A timer then would keep the card alive.
    if (!this.isConnected) {
      return;
    }

    const at = nextWake(this._data, this._unavailableFor(), this._now);
    if (at === this._wakeAt) {
      return;
    }

    clearTimeout(this._wakeTimer);
    this._wakeTimer = undefined;
    this._wakeAt = at;

    if (at !== undefined) {
      this._wakeTimer = setTimeout(
        () => {
          this._wakeAt = undefined;
          this._tick++;
        },
        Math.max(0, at - Date.now()),
      );
    }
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
   * Shown with something to show, or to say. Not while Home Assistant is
   * starting, or Spook is away: what dropped off is not known then.
   */
  private _updateShown(): void {
    const shown =
      this.preview ||
      this._status === "refused" ||
      (this._status === "known" &&
        (Boolean(this._config?.show_empty) || this._rows().length > 0));

    setShown(this, "card", shown);
  }

  private _unavailableFor(): number {
    return (
      toMilliseconds(this._config?.unavailable_for) ?? DEFAULT_UNAVAILABLE_FOR
    );
  }

  private _rows(): UnavailableRow[] {
    if (!this.hass || !this._data || this._status !== "known") {
      return [];
    }

    return unavailableRows(
      this.hass,
      this._data,
      this._unavailableFor(),
      this._now,
    );
  }

  private _shown(): UnavailableRow[] {
    const rows = this._rows();
    const max = this._config?.max_devices;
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
    .device {
      width: 100%;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px;
      border-radius: var(--ha-border-radius-md, 8px);
      color: inherit;
      text-decoration: none;
      outline: none;
      -webkit-tap-highlight-color: transparent;
    }
    a.device:hover .name,
    a.device:focus-visible .name {
      text-decoration: underline;
    }
    a.device:focus-visible {
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }
    /* Drawn like the icon of a tile, in the colour Home Assistant gives
       what is unavailable, faint, behind it. */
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
      color: var(--state-unavailable-color, var(--disabled-text-color));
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
    .gone {
      flex: none;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      text-align: end;
    }
    .more,
    .hint,
    .failed {
      margin: 0;
      padding: 0 16px 16px 64px;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
    }
    .failed {
      padding: 16px;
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
  element: SpookUnavailableDevicesCard,
  name: "Unavailable devices (Spook)",
  description:
    "The devices that dropped off, longest gone first, with a way to mark one as off on purpose. Gone when nothing is.",
  preview: true,
  documentationURL: "https://spook.boo/unavailable-devices-card",
});
