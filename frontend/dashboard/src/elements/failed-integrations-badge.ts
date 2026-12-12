/**
 * Failed integrations, as a badge: how many integrations are in trouble.
 * Gone at zero.
 *
 * The same entries as the failed integrations card, from the same
 * subscription. The names are on hover, and selected, it lists them: each
 * one opens its integration's page. The card is where an integration is
 * reloaded.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant } from "@spook/shared/hass";
import type { FailedIntegration } from "@spook/shared/websocket/failed-integrations-subscribe";
import {
  integrationName,
  integrationPath,
  loadEntryTranslations,
} from "@spook/shared/config-entry";
import { loadTranslations, localize } from "@spook/shared/localize";
import { defineBadge } from "../registration";
import { badgeStyles } from "./common/badge";
import { fireTapAction, setShown } from "./common/cards";
import { ListDialog, pressByKey, type ListContent } from "./common/list-dialog";
import {
  translationsKey,
  watchFailedIntegrations,
  type FailedStatus,
} from "./failed-integrations/entries";

const TAG = "spook-failed-integrations-badge";

// mdiPuzzleRemoveOutline: an integration that is not working.
const ICON =
  "M13.2 22V21.7C13.2 20.21 12 19 10.5 19C9 19 7.8 20.21 7.8 21.7V22H4C2.9 22 2 21.11 2 20V16.2H2.3C3.79 16.2 5 15 5 13.5S3.79 10.8 2.3 10.8H2V7C2 5.9 2.9 5 4 5H7.04C7.28 3.3 8.74 2 10.5 2S13.72 3.3 13.96 5H17C18.11 5 19 5.9 19 7V10.04C20.7 10.28 22 11.74 22 13.5C22 13.6 22 13.7 21.97 13.79C21.35 13.44 20.67 13.2 19.93 13.08C19.75 12.46 19.18 12 18.5 12H17V7H12V5.5C12 4.67 11.33 4 10.5 4S9 4.67 9 5.5V7H4V9.12C5.76 9.8 7 11.5 7 13.5S5.75 17.2 4 17.88V20H6.12C6.8 18.25 8.5 17 10.5 17C11.47 17 12.37 17.3 13.12 17.81C13.04 18.19 13 18.59 13 19C13 20.1 13.3 21.12 13.81 22H13.2M21.12 15.46L19 17.59L16.88 15.46L15.47 16.88L17.59 19L15.47 21.12L16.88 22.54L19 20.41L21.12 22.54L22.54 21.12L20.41 19L22.54 16.88L21.12 15.46Z";

export interface FailedIntegrationsBadgeConfig {
  type: string;
}

class SpookFailedIntegrationsBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: FailedIntegrationsBadgeConfig;

  @state() private _entries: FailedIntegration[] = [];

  @state() private _status: FailedStatus = "waiting";

  private readonly _list = new ListDialog(this, () => this._listContent());

  private _stopWatching?: () => void;

  private _translationsLanguage?: string;

  private _translatedFor = "";

  public static getStubConfig(): Omit<FailedIntegrationsBadgeConfig, "type"> {
    return {};
  }

  /**
   * No options, and still a form: without one, Home Assistant says its
   * visual editor does not support the badge, which reads like a fault.
   */
  public static getConfigForm() {
    return { schema: [] };
  }

  public setConfig(config: FailedIntegrationsBadgeConfig): void {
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
    if (changed.has("hass") && this.hass) {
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
      this._loadNames();
    }

    // A badge that could not read them stays, and says so: gone would read
    // as all is well.
    setShown(
      this,
      "badge",
      this.preview || this._status === "refused" || this._entries.length > 0,
    );

    // Nothing to list once the last one works again.
    if (!this._entries.length && this._list.open) {
      this._list.close();
    }
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const hass = this.hass;
    const refused = this._status === "refused";
    const label = refused
      ? localize(hass, "failed_integrations_card.failed")
      : localize(hass, "failed_integrations_badge.label", {
          count: this._entries.length,
        });
    const details = this._entries.map((entry) => this._name(entry));
    // A preview, like in the badge picker, shows what is there and does
    // nothing when pressed.
    const pressable = !this.preview && this._entries.length > 0;
    return html`
      <div
        class="badge"
        role=${pressable ? "button" : "img"}
        tabindex=${pressable ? "0" : nothing}
        aria-haspopup=${pressable ? "dialog" : nothing}
        aria-label=${[label, ...details].join(". ")}
        title=${[label, ...details].join("\n")}
        @click=${pressable ? this._open : nothing}
        @keydown=${pressable ? pressByKey(this._open) : nothing}
      >
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
          ${svg`<path d=${ICON}></path>`}
        </svg>
        <span class="content" aria-hidden="true"
          >${refused ? "?" : this._entries.length}</span
        >
      </div>
    `;
  }

  /** The integration, and which of its entries when it has more. */
  private _name(entry: FailedIntegration): string {
    const name = integrationName(this.hass!, entry.domain);
    return entry.only_entry ? name : `${name}: ${entry.title}`;
  }

  /** The list it opens: each integration, opening its page. */
  private _listContent(): ListContent {
    const hass = this.hass!;
    // Settings is for administrators only: for anybody else a row would
    // lead to a page that is not there. The list still says which ones.
    const admin = hass.user?.is_admin === true;
    return {
      title: localize(hass, "failed_integrations_badge.label", {
        count: this._entries.length,
      }),
      rows: this._entries.map((entry) => ({
        key: entry.entry_id,
        icon: { path: ICON },
        name: this._name(entry),
        select: admin
          ? () =>
              fireTapAction(this, {
                tap_action: {
                  action: "navigate",
                  navigation_path: integrationPath(entry),
                },
              })
          : undefined,
      })),
    };
  }

  private _open = (): void => {
    this._list.show();
  };

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchFailedIntegrations(
      this.hass,
      (entries, status) => {
        this._entries = entries;
        this._status = status;
      },
    );
  }

  /** The integrations' names, for the hover, once per set of domains. */
  private _loadNames(): void {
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
        console.error("Spook could not load the integrations' names", error);
        if (this._translatedFor === key) {
          this._translatedFor = "";
        }
      });
  }

  static styles = [
    badgeStyles,
    css`
      .icon {
        fill: var(--error-color);
      }
    `,
  ];
}

export default defineBadge({
  tag: TAG,
  element: SpookFailedIntegrationsBadge,
  name: "Failed integrations (Spook)",
  description:
    "How many integrations failed to set up or keep retrying. Gone when there are none.",
  preview: true,
  documentationURL:
    "https://spook.boo/failed-integrations-card#the-failed-integrations-badge",
});
