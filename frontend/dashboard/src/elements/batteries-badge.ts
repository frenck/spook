/**
 * Batteries, as a badge: how many batteries need attention. Gone at zero.
 *
 * The same batteries as the batteries card, decided the same way. The
 * names and levels are on hover, and selected, it lists them: each one
 * opens its more info.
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
import { defineBadge } from "../registration";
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
import { badgeStyles } from "./common/badge";
import { fireTapAction, setShown } from "./common/cards";
import { ListDialog, pressByKey, type ListContent } from "./common/list-dialog";

const TAG = "spook-batteries-badge";

export interface BatteriesBadgeConfig {
  type: string;
  /**
   * Low at or under this percentage. Without it, the level set in Spook's
   * panel, like the card.
   */
  threshold?: number;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

class SpookBatteriesBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: BatteriesBadgeConfig;

  @state() private _counted: CountedBatteries = new Set();

  @state() private _countedStatus: WatchStatus = "waiting";

  @state() private _lowBatteryLevel = DEFAULT_THRESHOLD;

  @state() private _homeBatteries?: HomeBatteries;

  @state() private _levelStatus: WatchStatus = "waiting";

  @state() private _tick = 0;

  private readonly _reader = new BatteryReader();

  private readonly _list = new ListDialog(this, () => this._listContent());

  private _stopWatching?: () => void;

  private _stopWatchingLevel?: () => void;

  private _silenceTimer?: ReturnType<typeof setTimeout>;

  private _silenceAt?: number;

  private _drawn?: unknown[];

  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<BatteriesBadgeConfig, "type"> {
    return {};
  }

  /** The editor: the threshold, with the card's words for it. */
  public static getConfigForm() {
    const field = (schema: FormField, part: "name" | "description") =>
      `batteries_card.editor.${schema.name}.${part}`;

    return {
      schema: [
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
      ],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))) || undefined,
    };
  }

  public setConfig(config: BatteriesBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    checkThreshold(config.threshold);
    this._config = config;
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

  /** Skips an update that changes nothing, like the card does. */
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
    return !(
      drawn && this._drawnWith().every((value, index) => value === drawn[index])
    );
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

    const rows = this._rows();
    setShown(this, "badge", this.preview || rows.length > 0);

    // Nothing to list once the last battery is fine again.
    if (!rows.length && this._list.open) {
      this._list.close();
    }
    this._scheduleSilence();
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    this._drawn = this._drawnWith();

    const hass = this.hass;
    const rows = this._rows();
    const label = localize(hass, "batteries_badge.label", {
      count: rows.length,
    });
    // Which ones and how low: on hover, one per line, and read out with the
    // count. Selected, the same in a list, for a phone, which has no hover.
    const details = rows.map((row) => `${row.name}: ${this._status(row)}`);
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
        <ha-icon class="icon" icon="mdi:battery-alert"></ha-icon>
        <span class="content" aria-hidden="true">${rows.length}</span>
      </div>
    `;
  }

  /** The list it opens: each battery, opening its more info. */
  private _listContent(): ListContent {
    const hass = this.hass!;
    const rows = this._rows();
    return {
      title: localize(hass, "batteries_badge.label", { count: rows.length }),
      rows: rows.map((row) => ({
        key: row.entityId,
        icon: { icon: batteryIcon(row), colour: batteryColour(row) },
        name: row.name,
        state: this._status(row),
        select: () =>
          fireTapAction(this, {
            entity: row.entityId,
            tap_action: { action: "more-info" },
          }),
      })),
    };
  }

  private _open = (): void => {
    this._list.show();
  };

  private _status(row: BatteryRow): string {
    const hass = this.hass!;
    if (row.silentSince) {
      const lastHeard = localize(hass, "batteries_card.last_heard", {
        time: timeAgo(row.silentSince, hass.language),
      });
      return `${localize(hass, "batteries_card.silent")}. ${lastHeard}`;
    }

    return row.level === undefined
      ? localize(hass, "batteries_card.low")
      : batteryLevel(hass, row.level);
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

  private _known(): boolean {
    return this._countedStatus === "known" && this._levelStatus === "known";
  }

  /** Wakes itself when the next battery goes silent, like the card. */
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
    return [this._rows(), hass.localize, hass.language];
  }

  /**
   * None before Spook said which batteries count, and where a battery is
   * low, like the card.
   */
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

  static styles = [
    badgeStyles,
    css`
      .icon {
        color: var(--state-sensor-battery-low-color);
      }
    `,
  ];
}

export default defineBadge({
  tag: TAG,
  element: SpookBatteriesBadge,
  name: "Batteries (Spook)",
  description:
    "How many batteries need attention, with your own threshold. Gone when all are fine.",
  preview: true,
  documentationURL: "https://spook.boo/batteries-card#the-batteries-badge",
});
