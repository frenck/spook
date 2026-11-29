/**
 * Repairs, as a badge: a wrench and how many issues are open. Gone at zero.
 *
 * The same issues as the repairs card, from the same subscription, with the
 * same choice of all of them or only Spook's. Selecting it opens Repairs in
 * Settings, for an administrator. Somebody else sees the count, and nothing
 * to press: Settings is not theirs to open.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineBadge } from "../registration";
import {
  ISSUES_OPTIONS,
  REPAIRS_PATH,
  isPlainClick,
  openIssues,
  openRepairs,
  setShown,
  watchRepairsIssues,
  type IssuesOption,
  type RepairsSnapshot,
  type RepairsWatch,
} from "./repairs/issues";

const TAG = "spook-repairs-badge";

// The wrench of Home Assistant's own repairs card, from Material Design Icons.
const ICON_WRENCH =
  "m22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9c-2-2-5-2.4-7.4-1.3L9 6L6 9L1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4";

export interface RepairsBadgeConfig {
  type: string;
  /** All of Home Assistant's issues, or only Spook's. */
  issues?: IssuesOption;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/** See the repairs card: the editor form is made without a `hass`. */
let latestHass: HomeAssistant | undefined;

class SpookRepairsBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: RepairsBadgeConfig;

  @state() private _snapshot: RepairsSnapshot = { failed: false };

  private _watch?: RepairsWatch;

  private _translationsLanguage?: string;

  public static getStubConfig(): Omit<RepairsBadgeConfig, "type"> {
    return { issues: "all" };
  }

  public static async getConfigForm() {
    const hass = latestHass;
    if (hass) {
      await loadTranslations(hass).catch(() => {
        // Without them, the fields go by their names.
      });
    }

    const field = (schema: FormField, part: "name" | "description") =>
      `repairs_card.editor.${schema.name}.${part}`;

    return {
      schema: [
        {
          name: "issues",
          selector: {
            select: {
              mode: "list",
              options: ISSUES_OPTIONS.map((value) => ({
                value,
                label:
                  (hass && localize(hass, `repairs_card.issues.${value}`)) ||
                  value,
              })),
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

  public setConfig(config: RepairsBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    if (
      config.issues !== undefined &&
      !ISSUES_OPTIONS.includes(config.issues)
    ) {
      throw new Error(`issues is one of: ${ISSUES_OPTIONS.join(", ")}`);
    }
    this._config = config;
  }

  public connectedCallback(): void {
    super.connectedCallback();
    this._startWatching();
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._watch?.stop();
    this._watch = undefined;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      latestHass = this.hass;
      this._startWatching();
      this._watch?.update(this.hass);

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

    // A badge that could not read the repairs stays, and says so: gone
    // would read as nothing to repair.
    setShown(
      this,
      "badge",
      this.preview || this._snapshot.failed || this._open().length > 0,
    );
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const open = this._open();
    const count = open.length;
    const worst = open[0]?.severity ?? "warning";
    // After a failed read the count is not known, whatever it was before.
    const unknown =
      this._snapshot.failed || this._snapshot.issues === undefined;
    // A number needs no translation, and a plural would: the words are for
    // a screen reader and on hover.
    const label = unknown
      ? localize(this.hass, "repairs_card.failed")
      : localize(this.hass, "repairs_badge.label", { count });
    const content = html`
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d=${ICON_WRENCH}></path>
      </svg>
      <span class="content" aria-hidden="true">${unknown ? "?" : count}</span>
    `;

    // A preview, like in the badge picker, shows what is there, and does
    // nothing when pressed: not with a mouse, not with a keyboard.
    if (!this.hass.user?.is_admin || this.preview) {
      return html`<div
        class="badge ${worst}"
        role="img"
        aria-label=${label}
        title=${label}
      >
        ${content}
      </div>`;
    }

    return html`
      <a
        class="badge ${worst}"
        href=${REPAIRS_PATH}
        aria-label=${label}
        title=${label}
        @click=${(event: MouseEvent) => {
          if (isPlainClick(event) && !this.preview) {
            event.preventDefault();
            openRepairs(this);
          }
        }}
      >
        ${content}
      </a>
    `;
  }

  private _startWatching(): void {
    if (!this.hass || !this.isConnected || this._watch) {
      return;
    }

    this._watch = watchRepairsIssues(this.hass, (snapshot) => {
      this._snapshot = snapshot;
    });
  }

  private _open() {
    return this._snapshot.issues
      ? openIssues(this._snapshot.issues, this._config?.issues)
      : [];
  }

  // Drawn like Home Assistant's own badges, from the same variables.
  static styles = css`
    :host {
      display: block;
      -webkit-tap-highlight-color: transparent;
    }
    :host([hidden]) {
      display: none;
    }
    .badge {
      --badge-color: var(--warning-color);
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
      color: inherit;
      text-decoration: none;
      outline: none;
      transition:
        box-shadow 180ms ease-in-out,
        border-color 180ms ease-in-out;
    }
    .badge.error,
    .badge.critical {
      --badge-color: var(--error-color);
    }
    a.badge {
      cursor: pointer;
    }
    a.badge:focus-visible {
      border-color: var(--badge-color);
      box-shadow:
        var(--ha-card-box-shadow, 0 0 0 0 transparent),
        0 0 0 1px var(--badge-color);
    }
    .icon {
      width: var(--ha-badge-icon-size, 18px);
      height: var(--ha-badge-icon-size, 18px);
      margin-inline-start: -4px;
      fill: var(--badge-color);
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
  element: SpookRepairsBadge,
  name: "Repairs (Spook)",
  description: "How many repairs are open. Gone when there are none.",
  preview: true,
  documentationURL: "https://spook.boo/repairs-card#the-repairs-badge",
});
