/**
 * Failed integrations: which integrations are in trouble, and why.
 *
 * Home Assistant shows an integration that failed to set up on its
 * integrations page in Settings, and nowhere else. This card shows it on a
 * dashboard: one row per config entry that failed to set up, keeps
 * retrying, could not migrate or would not unload, in Home Assistant's own
 * words for why, and since when. Selecting a row opens the integration in
 * Settings. With nothing in trouble, the card is not there at all, unless
 * it is asked to stay and say so.
 *
 * What counts and when is Spook's to say, not this card's: see
 * `spook/failed_integrations/subscribe`. A retry shows once it lasted a
 * quarter of an hour, counted over restarts, and nothing shows while Home
 * Assistant starts.
 *
 * Reload is for administrators only: Home Assistant refuses it to anybody
 * else, and the button is not there for them. Asking for a login again is
 * left out: that is a repair, on the repairs card.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import {
  entryReason,
  integrationName,
  integrationPath,
  loadEntryTranslations,
} from "@spook/shared/config-entry";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { FailedIntegration } from "@spook/shared/websocket/failed-integrations-subscribe";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { timeAgo } from "@spook/shared/time";
import { defineCard } from "../registration";
import { fireTapAction, isPlainClick, setShown } from "./common/cards";
import type { ghostMarkup } from "./common/ghost";
import { brandIconUrl, brandsToken } from "./failed-integrations/brands";
import {
  canReload,
  translationsKey,
  reloadEntry,
  sortEntries,
  watchFailedIntegrations,
  type FailedStatus,
  type ReloadOutcome,
} from "./failed-integrations/entries";

const TAG = "spook-failed-integrations-card";

type GhostMarkup = typeof ghostMarkup;

// mdiPuzzleOutline, for an integration whose icon could not be had.
const ICON_INTEGRATION =
  "M22,13.5C22,15.26 20.7,16.72 19,16.96V20A2,2 0 0,1 17,22H13.2V21.7A2.7,2.7 0 0,0 10.5,19C9,19 7.8,20.21 7.8,21.7V22H4A2,2 0 0,1 2,20V16.2H2.3C3.79,16.2 5,15 5,13.5C5,12 3.79,10.8 2.3,10.8H2V7A2,2 0 0,1 4,5H7.04C7.28,3.3 8.74,2 10.5,2C12.26,2 13.72,3.3 13.96,5H17A2,2 0 0,1 19,7V10.04C20.7,10.28 22,11.74 22,13.5M17,15H18.5A1.5,1.5 0 0,0 20,13.5A1.5,1.5 0 0,0 18.5,12H17V7H12V5.5A1.5,1.5 0 0,0 10.5,4A1.5,1.5 0 0,0 9,5.5V7H4V9.12C5.76,9.8 7,11.5 7,13.5C7,15.5 5.75,17.2 4,17.88V20H6.12C6.8,18.25 8.5,17 10.5,17C12.5,17 14.2,18.25 14.88,20H17V15Z";

/** How long what a reload did stays on its row. */
export const OUTCOME_SHOWN_FOR = 8_000;

/** How often "3 hours ago" is worked out again. */
const TICK = 60_000;

export interface FailedIntegrationsCardConfig {
  type: string;
  /** Above the list, like on Home Assistant's own cards. None by default. */
  title?: string;
  /** Stay, with the ghost, when nothing is in trouble. Gone by default. */
  show_empty?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/** What a reload did, on its row for a moment. */
interface Outcome {
  outcome: ReloadOutcome;
  /** The row as it was, for one that is gone because it works again. */
  entry: FailedIntegration;
  timer: ReturnType<typeof setTimeout>;
}

class SpookFailedIntegrationsCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the card keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: FailedIntegrationsCardConfig;

  @state() private _entries: FailedIntegration[] = [];

  @state() private _status: FailedStatus = "waiting";

  // The entries being reloaded right now, as they were when Reload was
  // pressed: a second press does nothing, and the row stays until it is
  // known what came of it.
  @state() private _reloading = new Map<string, FailedIntegration>();

  @state() private _outcomes = new Map<string, Outcome>();

  // For the integrations' icons. Empty while there is none.
  @state() private _token = "";

  private _askedForToken = false;

  // Icons that would not load, by domain: the puzzle piece in their place.
  @state() private _brokenIcons = new Set<string>();

  // Counts up every minute, so "3 hours ago" moves along.
  @state() private _tick = 0;

  // What draws the ghost, once its chunk is in. Empty while it loads.
  @state() private _ghost?: GhostMarkup | null;

  private _stopWatching?: () => void;

  private _ticker?: ReturnType<typeof setInterval>;

  private _translationsLanguage?: string;

  // The domains whose strings were asked for, per language.
  private _translatedFor = "";

  public static getStubConfig(): Omit<FailedIntegrationsCardConfig, "type"> {
    return {};
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `failed_integrations_card.editor.${schema.name}.${part}`;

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

  public setConfig(config: FailedIntegrationsCardConfig): void {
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
    this._ticker = setInterval(() => {
      this._tick++;
      if (this._rows().length) {
        this._refreshToken();
      }
    }, TICK);
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopWatching?.();
    this._stopWatching = undefined;
    clearInterval(this._ticker);
    this._ticker = undefined;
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

    if (this.hass) {
      this._loadEntryStrings();
    }

    if (this.hass && this._rows().length && !this._askedForToken) {
      this._askedForToken = true;
      this._refreshToken();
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
                ${localize(this.hass, "failed_integrations_card.failed")}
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

  private _row(entry: FailedIntegration) {
    const hass = this.hass!;
    const name = integrationName(hass, entry.domain);
    const label = entry.only_entry ? name : `${name}: ${entry.title}`;
    const outcome = this._outcomes.get(entry.entry_id)?.outcome;
    const reloading = this._reloading.has(entry.entry_id);
    const reason = outcome === "working" ? "" : entryReason(hass, entry);
    // Settings is for administrators only: for anybody else the row would
    // lead to a page that is not there.
    const admin = Boolean(hass.user?.is_admin);
    const details = html`
      ${this._icon(entry)}
      <span class="info">
        <span class="name"
          >${name}${
            entry.only_entry
              ? nothing
              : html`<span class="title"> · ${entry.title}</span>`
          }</span
        >
        <span class="status ${outcome ?? entry.state}"
          >${this._statusLine(entry, outcome, reloading)}</span
        >
        ${reason ? html`<span class="reason">${reason}</span>` : nothing}
      </span>
    `;

    return html`
      <li>
        ${
          admin
            ? html`<a
                class="entry"
                href=${integrationPath(entry)}
                @click=${(event: MouseEvent) => this._open(event, entry)}
                >${details}</a
              >`
            : html`<div class="entry">${details}</div>`
        }
        ${
          admin && canReload(entry) && outcome !== "working"
            ? html`<button
                type="button"
                class="reload"
                aria-label=${`${localize(hass, "failed_integrations_card.reload")}: ${label}`}
                ?disabled=${reloading || entry.trying}
                @click=${() => this._reload(entry)}
              >
                ${localize(hass, "failed_integrations_card.reload")}
              </button>`
            : nothing
        }
      </li>
    `;
  }

  /** What is wrong, and since when; or what a reload just did. */
  private _statusLine(
    entry: FailedIntegration,
    outcome: ReloadOutcome | undefined,
    reloading: boolean,
  ): string {
    const hass = this.hass!;

    if (outcome) {
      return localize(hass, `failed_integrations_card.outcome.${outcome}`);
    }
    if (reloading || entry.trying) {
      return localize(hass, "failed_integrations_card.trying");
    }

    const what = localize(
      hass,
      `failed_integrations_card.state.${entry.state}`,
    );
    if (!entry.since) {
      return what;
    }

    // Read so "3 hours ago" moves along with the minutes.
    void this._tick;
    return `${what} · ${timeAgo(entry.since, hass.language)}`;
  }

  /** The integration's own icon, the one its page in Settings shows. */
  private _icon(entry: FailedIntegration) {
    if (this._token && !this._brokenIcons.has(entry.domain)) {
      return html`<img
        class="icon"
        alt=""
        src=${brandIconUrl(entry.domain, this._token, this.hass!.themes.darkMode)}
        referrerpolicy="no-referrer"
        @error=${() => {
          this._brokenIcons = new Set(this._brokenIcons).add(entry.domain);
        }}
      />`;
    }

    return html`<span class="icon fallback">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        ${svg`<path d=${ICON_INTEGRATION}></path>`}
      </svg>
    </span>`;
  }

  /** Nothing in trouble, on a card asked to stay, or one being edited. */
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
        <p>${localize(this.hass!, "failed_integrations_card.empty")}</p>
      </div>
    `;
  }

  private _open(event: MouseEvent, entry: FailedIntegration): void {
    if (this.preview) {
      event.preventDefault();
      return;
    }
    if (!isPlainClick(event)) {
      return;
    }

    event.preventDefault();
    fireTapAction(this, {
      tap_action: {
        action: "navigate",
        navigation_path: integrationPath(entry),
      },
    });
  }

  private async _reload(entry: FailedIntegration): Promise<void> {
    // A preview shows the button, and pressing it there would reload.
    if (this.preview) {
      return;
    }

    this._reloading = new Map(this._reloading).set(entry.entry_id, entry);
    let outcome: ReloadOutcome;
    try {
      outcome = await reloadEntry(this.hass!, entry);
    } finally {
      const reloading = new Map(this._reloading);
      reloading.delete(entry.entry_id);
      this._reloading = reloading;
    }

    // Not next to a list nobody vouches for, like during a reconnect.
    if (this._status === "known") {
      this._showOutcome(entry, outcome);
    }
  }

  private _showOutcome(entry: FailedIntegration, outcome: ReloadOutcome): void {
    const outcomes = new Map(this._outcomes);
    const before = outcomes.get(entry.entry_id);
    clearTimeout(before?.timer);

    outcomes.set(entry.entry_id, {
      outcome,
      entry,
      timer: setTimeout(() => {
        const after = new Map(this._outcomes);
        after.delete(entry.entry_id);
        this._outcomes = after;
      }, OUTCOME_SHOWN_FOR),
    });
    this._outcomes = outcomes;
  }

  private _forgetOutcomes(): void {
    if (!this._outcomes.size) {
      return;
    }

    for (const { timer } of this._outcomes.values()) {
      clearTimeout(timer);
    }
    this._outcomes = new Map();
  }

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchFailedIntegrations(
      this.hass,
      (entries, status) => {
        this._entries = entries;
        this._status = status;

        // What a reload did was said about the list from before. The next
        // list, after a reconnect or with Spook back, speaks for itself.
        if (status !== "known") {
          this._forgetOutcomes();
        }
      },
    );
  }

  /** The integrations' names and reasons, once per set of domains. */
  private _loadEntryStrings(): void {
    const hass = this.hass!;
    const needed = translationsKey(this._entries);
    const key = `${hass.language}:${needed}`;
    if (!needed || key === this._translatedFor) {
      return;
    }

    this._translatedFor = key;
    loadEntryTranslations(hass, this._entries)
      .then(() => this.requestUpdate())
      .catch((error: unknown) => {
        console.error("Spook could not load the integrations' strings", error);
        if (this._translatedFor === key) {
          this._translatedFor = "";
        }
      });
  }

  /**
   * Asks for the token of the icons. Kept for half an hour, so this mostly
   * answers from what it has, and the icons only load again when it changed.
   */
  private _refreshToken(): void {
    if (!this.hass) {
      return;
    }

    void brandsToken(this.hass).then((token) => {
      if ((token ?? "") !== this._token) {
        this._token = token ?? "";

        // An icon that failed with the old token, like one asked for
        // while Home Assistant restarted, may load with this one.
        this._brokenIcons = new Set();
      }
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
   * Shown with something to show. Not before Spook said what is in trouble,
   * like while Home Assistant starts: "all is well" is not known then, and
   * the dashboard does not jump on every load.
   */
  private _updateShown(): void {
    const shown =
      this.preview ||
      (Boolean(this._config?.show_empty) && this._status === "known") ||
      this._status === "refused" ||
      this._rows().length > 0;

    setShown(this, "card", shown);
  }

  /**
   * The entries in trouble, the ones being reloaded, and the ones a reload
   * just fixed, for as long as that is shown on them.
   */
  private _rows(): FailedIntegration[] {
    if (!this.hass) {
      return [];
    }

    const rows = [...this._entries];

    // Only next to a list Spook stands behind. After a reconnect, or with
    // Spook away, "working again" would be a word from before.
    if (this._status !== "known") {
      return sortEntries(this.hass, rows);
    }

    const kept = [
      // A reload under way, of an entry that set up before Home Assistant
      // answered the reload: the row waits for what came of it.
      ...this._reloading.values(),
      ...[...this._outcomes.values()]
        .filter(({ outcome }) => outcome === "working")
        .map(({ entry }) => entry),
    ];
    for (const entry of kept) {
      if (!rows.some((row) => row.entry_id === entry.entry_id)) {
        rows.push(entry);
      }
    }
    return sortEntries(this.hass, rows);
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
    .entry {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 4px 8px 16px;
      border-radius: var(--ha-border-radius-md, 8px);
      color: inherit;
      text-decoration: none;
      outline: none;
      -webkit-tap-highlight-color: transparent;
    }
    a.entry:hover .name,
    a.entry:focus-visible .name {
      text-decoration: underline;
    }
    .entry:focus-visible {
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }
    .icon {
      flex: none;
      width: 36px;
      height: 36px;
      object-fit: contain;
    }
    .icon.fallback {
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--secondary-text-color);
    }
    .icon.fallback svg {
      width: 24px;
      height: 24px;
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
    .title {
      font-weight: var(--ha-font-weight-normal, 400);
      color: var(--secondary-text-color);
    }
    .status {
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
      color: var(--error-color);
    }
    .status.setup_retry,
    .status.failed_unload,
    .status.restart,
    .status.still_failing {
      color: var(--warning-color);
    }
    .status.working {
      color: var(--success-color);
    }
    .reason {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .reload {
      flex: none;
      margin: 0;
      border: none;
      background: none;
      font: inherit;
      cursor: pointer;
      padding: 6px 10px;
      border-radius: var(--ha-border-radius-md, 8px);
      color: var(--primary-color);
      font-size: var(--ha-font-size-s, 12px);
      font-weight: var(--ha-font-weight-medium, 500);
      -webkit-tap-highlight-color: transparent;
    }
    .reload:hover:not(:disabled) {
      background-color: var(--secondary-background-color);
    }
    .reload:focus-visible {
      outline: 2px solid var(--primary-color);
    }
    .reload:disabled {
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
  element: SpookFailedIntegrationsCard,
  name: "Failed integrations (Spook)",
  description:
    "Which integrations failed to set up or keep retrying, and why. Reload from the card. Gone when all is well.",
  preview: true,
  documentationURL: "https://spook.boo/failed-integrations-card",
});
