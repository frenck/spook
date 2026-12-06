/**
 * Unavailable devices, as a badge: how many dropped off. Gone at zero.
 *
 * The same rows as the unavailable devices card, decided the same way, so
 * a hub with what is behind it counts once, like on the card. The names
 * are on hover, and selected, it lists them: each one opens its page.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { timeAgo } from "@spook/shared/time";
import type { SpookUnavailableDevices } from "@spook/shared/websocket/unavailable-devices-subscribe";
import { defineBadge } from "../registration";
import { badgeStyles } from "./common/badge";
import { fireTapAction, setShown } from "./common/cards";
import { ListDialog, pressByKey, type ListContent } from "./common/list-dialog";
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

const TAG = "spook-unavailable-devices-badge";

export interface UnavailableDevicesBadgeConfig {
  type: string;
  /** Gone at least this long before it counts. A day by default. */
  unavailable_for?: unknown;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

class SpookUnavailableDevicesBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: UnavailableDevicesBadgeConfig;

  @state() private _data?: SpookUnavailableDevices;

  @state() private _status: DevicesStatus = "waiting";

  @state() private _tick = 0;

  private readonly _list = new ListDialog(this, () => this._listContent());

  private _stopWatching?: () => void;

  private _wakeTimer?: ReturnType<typeof setTimeout>;

  /** The time of this update, one moment for all of it, like the card. */
  private _now = Date.now();

  private _wakeAt?: number;

  private _translationsLanguage?: string;

  private _titlesFor = new Set<string>();

  public static getStubConfig(): Omit<UnavailableDevicesBadgeConfig, "type"> {
    return {};
  }

  /** The editor: how long, with the card's words for it. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `unavailable_devices_card.editor.${schema.name}.${part}`;

    return {
      schema: [{ name: "unavailable_for", selector: { duration: {} } }],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))) || undefined,
    };
  }

  public setConfig(config: UnavailableDevicesBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    checkUnavailableFor(config.unavailable_for);
    this._config = config;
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

  /** Skips an update for a state change in the house, like the card does. */
  protected shouldUpdate(changed: PropertyValues<this>): boolean {
    const before = changed.get("hass") as HomeAssistant | undefined;
    if (!this.hass || !before || changed.size !== 1) {
      return true;
    }

    if (this.hass.language !== this._translationsLanguage) {
      return true;
    }

    return (
      before.devices !== this.hass.devices ||
      before.localize !== this.hass.localize
    );
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    this._now = Date.now();

    if (changed.has("hass") && this.hass) {
      this._watch();
      this._loadStrings();
    }

    const rows = this._rows();
    setShown(this, "badge", this.preview || rows.length > 0);

    // Nothing to list once the last device is back.
    if (!rows.length && this._list.open) {
      this._list.close();
    }
    this._scheduleWake();
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const hass = this.hass;
    const rows = this._rows();
    const label = localize(hass, "unavailable_devices_badge.label", {
      count: rows.length,
    });
    // Which ones and since when: on hover, one per line, and read out with
    // the count. Selected, the same in a list, for a phone, which has no
    // hover.
    const details = rows.map((row) => `${row.name}: ${this._gone(row)}`);
    // A preview, like in the badge picker, shows what is there and does
    // nothing when pressed.
    const pressable = !this.preview && rows.length > 0;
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
        <ha-icon class="icon" icon="mdi:lan-disconnect"></ha-icon>
        <span class="content" aria-hidden="true">${rows.length}</span>
      </div>
    `;
  }

  /** The list it opens: each device, opening its page. */
  private _listContent(): ListContent {
    const hass = this.hass!;
    const rows = this._rows();
    // The device page is Settings, which a user without admin rights
    // cannot open. The list still says which ones.
    const admin = hass.user?.is_admin === true;
    return {
      title: localize(hass, "unavailable_devices_badge.label", {
        count: rows.length,
      }),
      rows: rows.map((row) => ({
        key: row.key,
        icon: {
          icon:
            row.kind === "integration"
              ? "mdi:puzzle-outline"
              : "mdi:lan-disconnect",
        },
        name: row.name,
        state: this._gone(row),
        select: admin
          ? () =>
              fireTapAction(this, {
                tap_action: { action: "navigate", navigation_path: row.path },
              })
          : undefined,
      })),
    };
  }

  private _open = (): void => {
    this._list.show();
  };

  private _gone(row: UnavailableRow): string {
    const hass = this.hass!;
    return localize(hass, "unavailable_devices_card.gone", {
      time: timeAgo(row.since, hass.language),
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

  /** The names of the integrations, for a whole integration gone. */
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
      for (const domain of domains) {
        this._titlesFor.delete(domain);
      }
    });
  }

  /** Wakes itself when the next device counts, and hourly, like the card. */
  private _scheduleWake(): void {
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

  private _unavailableFor(): number {
    return (
      toMilliseconds(this._config?.unavailable_for) ?? DEFAULT_UNAVAILABLE_FOR
    );
  }

  /** None while Home Assistant starts or Spook is away, like the card. */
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

  static styles = [
    badgeStyles,
    css`
      .icon {
        color: var(--state-unavailable-color, var(--disabled-text-color));
      }
    `,
  ];
}

export default defineBadge({
  tag: TAG,
  element: SpookUnavailableDevicesBadge,
  name: "Unavailable devices (Spook)",
  description: "How many devices dropped off. Gone when none did.",
  preview: true,
  documentationURL:
    "https://spook.boo/unavailable-devices-card#the-unavailable-devices-badge",
});
