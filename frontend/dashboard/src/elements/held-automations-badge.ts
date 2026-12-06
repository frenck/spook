/**
 * Held automations, as a badge: how many automations Spook has on hold.
 * Gone at zero.
 *
 * The same automations as the held automations card, from the same
 * subscription. The names and their times are on hover, and selected, it
 * lists them: each one opens its more info. The card is where a hold is
 * ended.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant } from "@spook/shared/hass";
import type { HeldAutomations } from "@spook/shared/websocket/held-automations-subscribe";
import { loadTranslations, localize } from "@spook/shared/localize";
import { defineBadge } from "../registration";
import {
  watchHeldAutomations,
  type HeldStatus,
} from "./automation-actions/held-automations";
import { formatUntil } from "./automation-actions/until";
import { badgeStyles } from "./common/badge";
import { fireTapAction, setShown } from "./common/cards";
import { ListDialog, pressByKey, type ListContent } from "./common/list-dialog";
import {
  ICON_SNOOZE,
  ICON_TURN_ON_FOR,
  heldRows,
  type HeldRow,
} from "./held-automations/held";

const TAG = "spook-held-automations-badge";

export interface HeldAutomationsBadgeConfig {
  type: string;
}

class SpookHeldAutomationsBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: HeldAutomationsBadgeConfig;

  @state() private _held: HeldAutomations = {};

  @state() private _status: HeldStatus = "waiting";

  private readonly _list = new ListDialog(this, () => this._listContent());

  private _stopWatching?: () => void;

  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<HeldAutomationsBadgeConfig, "type"> {
    return {};
  }

  /**
   * No options, and still a form: without one, Home Assistant says its
   * visual editor does not support the badge, which reads like a fault.
   */
  public static getConfigForm() {
    return { schema: [] };
  }

  public setConfig(config: HeldAutomationsBadgeConfig): void {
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

    // A badge that could not read the holds stays, and says so: gone would
    // read as nothing on hold.
    setShown(
      this,
      "badge",
      this.preview || this._status === "refused" || this._count() > 0,
    );

    // Nothing to list once the last hold ends.
    if (!this._count() && this._list.open) {
      this._list.close();
    }
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const hass = this.hass;
    const refused = this._status === "refused";
    const rows = heldRows(hass, this._held);
    const label = refused
      ? localize(hass, "held_automations_card.failed")
      : localize(hass, "held_automations_badge.label", { count: rows.length });
    // Which ones and until when: on hover, one per line, and read out with
    // the count. Selected, the same in a list, for a phone, which has no
    // hover.
    const details = rows.map((row) => `${row.name}: ${this._until(row)}`);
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
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d=${ICON_SNOOZE}></path>
        </svg>
        <span class="content" aria-hidden="true"
          >${refused ? "?" : rows.length}</span
        >
      </div>
    `;
  }

  /** When it goes back, in words. */
  private _until(row: HeldRow): string {
    return localize(
      this.hass!,
      `automation_actions_feature.${row.state === "off" ? "back_at" : "on_until"}`,
      { time: formatUntil(this.hass!, new Date(row.until)) },
    );
  }

  /** The list it opens: each automation, opening its more info. */
  private _listContent(): ListContent {
    const hass = this.hass!;
    const rows = heldRows(hass, this._held);
    return {
      title: localize(hass, "held_automations_badge.label", {
        count: rows.length,
      }),
      rows: rows.map((row) => ({
        key: row.entityId,
        icon: { path: row.state === "off" ? ICON_SNOOZE : ICON_TURN_ON_FOR },
        name: row.name,
        state: this._until(row),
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

  private _watch(): void {
    if (!this.hass || !this.isConnected || this._stopWatching) {
      return;
    }

    this._stopWatching = watchHeldAutomations(this.hass, (held, status) => {
      this._held = held;
      this._status = status;
    });
  }

  private _count(): number {
    return this.hass ? heldRows(this.hass, this._held).length : 0;
  }

  static styles = [
    badgeStyles,
    css`
      .icon {
        fill: var(
          --state-automation-off-color,
          var(--state-automation-inactive-color, var(--state-inactive-color))
        );
      }
    `,
  ];
}

export default defineBadge({
  tag: TAG,
  element: SpookHeldAutomationsBadge,
  name: "Held automations (Spook)",
  description:
    "How many automations are snoozed or on for a while. Gone when there are none.",
  preview: true,
  documentationURL:
    "https://spook.boo/held-automations-card#the-held-automations-badge",
});
