/**
 * Repairs: what is wrong in this home, on a dashboard.
 *
 * The open issues of Settings, Repairs, worst first: the title the way Home
 * Assistant writes it, how bad, since when, and who raised it. All of them,
 * or only Spook's. With nothing wrong, the card is not there at all, unless
 * it is asked to stay and say so.
 *
 * Dashboards are for everybody in the house, and Home Assistant lets every
 * user read the issues. Fixing and ignoring is for administrators, the way
 * Settings is: somebody else sees the list, and nothing to press.
 *
 * Selecting an issue opens Repairs in Settings. Not the issue itself: Home
 * Assistant has no address for one issue, and its dialog and fix flow are
 * its own, not something a card can open.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import {
  ignoreRepairsIssue,
  integrationName,
  issueTitle,
  loadIssueTranslations,
  type RepairsIssue,
} from "@spook/shared/repairs";
import { timeAgo } from "@spook/shared/time";
import { defineCard } from "../registration";
import type { ghostMarkup } from "./repairs/ghost";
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

const TAG = "spook-repairs-card";

type GhostMarkup = typeof ghostMarkup;

// From Material Design Icons, the ones Home Assistant's Repairs uses.
const SEVERITY_ICONS = {
  critical:
    "M8.27 3L3 8.27v7.46L8.27 21h7.46C17.5 19.24 21 15.73 21 15.73V8.27L15.73 3M9.1 5h5.8L19 9.1v5.8L14.9 19H9.1L5 14.9V9.1m6 5.9h2v2h-2zm0-8h2v6h-2z",
  error:
    "M11 15h2v2h-2zm0-8h2v6h-2zm1-5C6.47 2 2 6.5 2 12a10 10 0 0 0 10 10a10 10 0 0 0 10-10A10 10 0 0 0 12 2m0 18a8 8 0 0 1-8-8a8 8 0 0 1 8-8a8 8 0 0 1 8 8a8 8 0 0 1-8 8",
  warning: "M12 2L1 21h22M12 6l7.53 13H4.47M11 10v4h2v-4m-2 6v2h2v-2",
};

export interface RepairsCardConfig {
  type: string;
  /** Above the list, like on Home Assistant's own cards. None by default. */
  title?: string;
  /** All of Home Assistant's issues, or only Spook's. */
  issues?: IssuesOption;
  /** At most this many, and a link to the rest. All of them by default. */
  max_issues?: number;
  /** Stay, with the ghost, when nothing is wrong. Gone by default. */
  show_empty?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/**
 * The `hass` the last of these cards was drawn with. The editor form is
 * asked for without one, and the choices of a select are fixed when it is
 * made: no `computeLabel` reaches them. The card being edited is drawn next
 * to the editor, so by the time someone opens it there is one.
 */
let latestHass: HomeAssistant | undefined;

class SpookRepairsCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the card keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: RepairsCardConfig;

  @state() private _snapshot: RepairsSnapshot = { failed: false };

  // The issues being ignored right now, so a second press does nothing.
  @state() private _ignoring = new Set<string>();

  // An Ignore that did not go through, said on the card until the next one
  // works or the list changes.
  @state() private _ignoreFailed = false;

  // What draws the ghost, once its chunk is in. Empty while it loads.
  @state() private _ghost?: GhostMarkup | null;

  private _watch?: RepairsWatch;

  // What the strings were last loaded for: the language, and the
  // integrations whose issues are on the card.
  private _translationsFor?: string;

  public static getStubConfig(): Omit<RepairsCardConfig, "type"> {
    return { issues: "all", max_issues: 5 };
  }

  /** The editor, a form Home Assistant draws itself. */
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
        { name: "title", selector: { text: {} } },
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
        {
          name: "max_issues",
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

  public setConfig(config: RepairsCardConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    if (
      config.issues !== undefined &&
      !ISSUES_OPTIONS.includes(config.issues)
    ) {
      throw new Error(`issues is one of: ${ISSUES_OPTIONS.join(", ")}`);
    }
    if (
      config.max_issues !== undefined &&
      !(Number.isInteger(config.max_issues) && config.max_issues > 0)
    ) {
      throw new Error("max_issues is a whole number, 1 or more");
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
    }

    if (this.hass) {
      this._loadTranslations();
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

    const { failed, issues } = this._snapshot;
    const open = this._open();
    const shown = this._shown();
    const more = open.length - shown.length;
    const isAdmin = this.hass.user?.is_admin ?? false;

    return html`
      <ha-card
        .header=${this._config.title || undefined}
        ?inert=${this.preview}
      >
        ${
          failed
            ? html`<p class="problem">
                ${localize(this.hass, "repairs_card.failed")}
              </p>`
            : nothing
        }
        ${
          this._ignoreFailed
            ? html`<p class="problem">
                ${localize(this.hass, "repairs.failed")}
              </p>`
            : nothing
        }
        ${
          shown.length
            ? html`<ul>
                ${shown.map((issue) => this._issue(issue, isAdmin))}
              </ul>`
            : nothing
        }
        ${more > 0 ? this._more(more, isAdmin) : nothing}
        ${issues && !failed && !open.length ? this._empty() : nothing}
      </ha-card>
    `;
  }

  private _issue(issue: RepairsIssue, isAdmin: boolean) {
    const hass = this.hass!;
    const title = issueTitle(hass, issue);
    const severity =
      issue.severity in SEVERITY_ICONS ? issue.severity : "warning";

    const content = html`
      <span class="icon ${severity}">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          ${svg`<path d=${SEVERITY_ICONS[severity]}></path>`}
        </svg>
      </span>
      <span class="info">
        <span class="title">${title}</span>
        <span class="meta">
          <span class="severity ${severity}">
            ${localize(hass, `severity.${severity}`) || severity}
          </span>
          ·
          ${localize(hass, "repairs_card.reported", {
            time: timeAgo(issue.created, hass.language),
            integration: integrationName(hass, issue),
          })}
        </span>
      </span>
    `;

    if (!isAdmin) {
      return html`<li><div class="issue">${content}</div></li>`;
    }

    const key = `${issue.domain}.${issue.issue_id}`;
    return html`
      <li>
        <a class="issue" href=${REPAIRS_PATH} @click=${this._openRepairs}>
          ${content}
        </a>
        <button
          type="button"
          class="ignore"
          aria-label=${`${localize(hass, "repairs_card.ignore")}: ${title}`}
          ?disabled=${this._ignoring.has(key)}
          @click=${() => this._ignore(issue, key)}
        >
          ${localize(hass, "repairs_card.ignore")}
        </button>
      </li>
    `;
  }

  private _more(count: number, isAdmin: boolean) {
    const text = localize(this.hass!, "repairs_card.more", { count });

    return isAdmin
      ? html`<a class="more" href=${REPAIRS_PATH} @click=${this._openRepairs}
          >${text}</a
        >`
      : html`<p class="more">${text}</p>`;
  }

  /** Nothing wrong, on a card asked to stay, or one being edited. */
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
        <p>${localize(this.hass!, "repairs_card.empty")}</p>
      </div>
    `;
  }

  private readonly _openRepairs = (event: MouseEvent): void => {
    if (this.preview) {
      event.preventDefault();
      return;
    }
    if (!isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    openRepairs(this);
  };

  /**
   * Ignores it, the way the Ignore of Home Assistant's own Repairs does:
   * straight away, without a question. It goes to the ignored ones in
   * Settings, Repairs, where it can be taken back.
   */
  private async _ignore(issue: RepairsIssue, key: string): Promise<void> {
    // A preview shows the button, and an Ignore there would ignore for real.
    if (this.preview) {
      return;
    }

    this._ignoring = new Set(this._ignoring).add(key);
    this._ignoreFailed = false;

    try {
      await ignoreRepairsIssue(this.hass!, issue, true);
      this._watch?.refresh();
    } catch (error) {
      console.error("Spook could not ignore the issue", error);
      this._ignoreFailed = true;
    } finally {
      const ignoring = new Set(this._ignoring);
      ignoring.delete(key);
      this._ignoring = ignoring;
    }
  }

  private _startWatching(): void {
    if (!this.hass || !this.isConnected || this._watch) {
      return;
    }

    this._watch = watchRepairsIssues(this.hass, (snapshot) => {
      this._snapshot = snapshot;
      this._ignoreFailed = false;
    });
  }

  /**
   * Spook's own strings, and the titles and names of the integrations
   * whose issues are on the card. The frontend loads those for Settings,
   * not for a dashboard. Asked again only when one of them changes: asked
   * on every state change of the whole house, it adds up.
   */
  private _loadTranslations(): void {
    const hass = this.hass!;
    const domains = [
      ...new Set(this._open().map((issue) => issue.domain)),
    ].sort();
    const wanted = `${hass.language}:${domains.join(",")}`;

    if (wanted === this._translationsFor) {
      return;
    }
    this._translationsFor = wanted;

    Promise.all([
      loadTranslations(hass),
      domains.length ? loadIssueTranslations(hass, domains) : undefined,
    ]).catch((error: unknown) => {
      console.error("Spook could not load its strings", error);

      // Asked again on the next update, rather than never.
      if (this._translationsFor === wanted) {
        this._translationsFor = undefined;
      }
    });
  }

  private _wantsGhost(): boolean {
    return Boolean(this._config?.show_empty || this.preview);
  }

  private _loadGhost(): void {
    this._ghost = null;
    import("./repairs/ghost")
      .then(({ ghostMarkup }) => {
        this._ghost = ghostMarkup;
      })
      .catch((error: unknown) => {
        console.error("Spook could not draw the ghost", error);
      });
  }

  /**
   * Shown with something to show. Before the list is read, too, unless it
   * would only be the ghost: the card turns up with issues in it, and an
   * empty home's dashboard does not jump on every load.
   */
  private _updateShown(): void {
    const { failed, issues } = this._snapshot;
    const shown =
      this.preview ||
      Boolean(this._config?.show_empty) ||
      failed ||
      (issues !== undefined && this._open().length > 0);

    setShown(this, "card", shown);
  }

  private _open(): RepairsIssue[] {
    return this._snapshot.issues
      ? openIssues(this._snapshot.issues, this._config?.issues)
      : [];
  }

  private _shown(): RepairsIssue[] {
    const open = this._open();
    const max = this._config?.max_issues;
    return max ? open.slice(0, max) : open;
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
    .issue {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 4px 8px 16px;
      color: inherit;
      text-decoration: none;
      border-radius: var(--ha-border-radius-md, 8px);
      outline: none;
    }
    a.issue:hover .title,
    a.issue:focus-visible .title {
      text-decoration: underline;
    }
    a.issue:focus-visible {
      box-shadow: inset 0 0 0 2px var(--primary-color);
    }
    /* Drawn like the icon of a tile: the colour, faint, behind it. */
    .icon {
      position: relative;
      flex: none;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      border-radius: 50%;
      color: var(--warning-color);
      overflow: hidden;
    }
    .icon::before {
      content: "";
      position: absolute;
      inset: 0;
      background-color: currentColor;
      opacity: 0.2;
    }
    .icon.error,
    .icon.critical {
      color: var(--error-color);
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
    .title {
      color: var(--primary-text-color);
      font-size: var(--ha-font-size-m, 14px);
      font-weight: var(--ha-font-weight-medium, 500);
      line-height: var(--ha-line-height-condensed, 1.2);
      overflow-wrap: anywhere;
    }
    .meta {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    .severity.error,
    .severity.critical {
      color: var(--error-color);
    }
    .ignore {
      flex: none;
      margin: 0;
      padding: 6px 10px;
      border: none;
      border-radius: var(--ha-border-radius-md, 8px);
      background: none;
      color: var(--primary-color);
      font-family: inherit;
      font-size: var(--ha-font-size-s, 12px);
      font-weight: var(--ha-font-weight-medium, 500);
      cursor: pointer;
    }
    .ignore:hover:not(:disabled) {
      background-color: var(--secondary-background-color);
    }
    .ignore:focus-visible {
      outline: 2px solid var(--primary-color);
    }
    .ignore:disabled {
      cursor: progress;
      color: var(--disabled-text-color);
    }
    .more {
      display: block;
      margin: 0;
      padding: 4px 16px 16px 64px;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      text-decoration: none;
    }
    a.more {
      color: var(--primary-color);
    }
    a.more:hover,
    a.more:focus-visible {
      text-decoration: underline;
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
  element: SpookRepairsCard,
  name: "Repairs (Spook)",
  description:
    "What is wrong in this home: the open repairs, worst first. Gone when there is nothing.",
  preview: true,
  documentationURL: "https://spook.boo/repairs-card",
});
