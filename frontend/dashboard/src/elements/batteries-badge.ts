/**
 * Batteries, as a badge: how many batteries need attention. Gone at zero.
 *
 * The same batteries as the batteries card, decided the same way. Nothing
 * to press: the card is where they are, and opening one battery out of
 * three would be a guess. The names and levels are on hover.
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
  type BatteryRow,
} from "./batteries/batteries";
import { batteryLevel, checkThreshold } from "./batteries/format";
import { watchSpookLowBatteryLevel } from "./batteries/level";
import { watchSpookLabel, type LabelStatus } from "./batteries/label";
import { setShown } from "./common/cards";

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

  @state() private _labelId: string | null = null;

  @state() private _labelStatus: LabelStatus = "waiting";

  @state() private _lowBatteryLevel = DEFAULT_THRESHOLD;

  @state() private _levelStatus: LabelStatus = "waiting";

  @state() private _tick = 0;

  private readonly _reader = new BatteryReader();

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

    setShown(this, "badge", this.preview || this._rows().length > 0);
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
    // count. Not a stop for the keyboard, for something that does nothing.
    const details = rows.map((row) => `${row.name}: ${this._status(row)}`);

    return html`
      <div
        class="badge"
        role="img"
        aria-label=${[label, ...details].join(". ")}
        title=${[label, ...details].join("\n")}
      >
        <ha-icon class="icon" icon="mdi:battery-alert"></ha-icon>
        <span class="content" aria-hidden="true">${rows.length}</span>
      </div>
    `;
  }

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

    this._stopWatching = watchSpookLabel(this.hass, (labelId, status) => {
      this._labelId = labelId;
      this._labelStatus = status;
    });
    this._stopWatchingLevel = watchSpookLowBatteryLevel(
      this.hass,
      (level, status) => {
        this._lowBatteryLevel = level;
        this._levelStatus = status;
      },
    );
  }

  /** Wakes itself when the next battery goes silent, like the card. */
  private _scheduleSilence(): void {
    // Read first: with nothing else asking for the rows, like a card that
    // stays anyway, or a preview, the reader would answer from before.
    this._rows();
    const at = this._reader.nextWake(Date.now());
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
   * None before Spook said which label is its own, and where a battery is
   * low, like the card.
   */
  private _rows(): BatteryRow[] {
    const known =
      this._labelStatus === "known" &&
      (this._config?.threshold !== undefined || this._levelStatus === "known");
    if (!this.hass || !known) {
      return [];
    }

    return this._reader.rows(this.hass, {
      labelId: this._labelId,
      threshold: this._config?.threshold ?? this._lowBatteryLevel,
      now: Date.now(),
    });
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
      padding: 0 12px;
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
    }
    .icon {
      --mdc-icon-size: var(--ha-badge-icon-size, 18px);
      margin-inline-start: -4px;
      color: var(--state-sensor-battery-low-color);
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
  element: SpookBatteriesBadge,
  name: "Batteries (Spook)",
  description:
    "How many batteries need attention, with your own threshold. Gone when all are fine.",
  preview: true,
  documentationURL: "https://spook.boo/batteries-card#the-batteries-badge",
});
