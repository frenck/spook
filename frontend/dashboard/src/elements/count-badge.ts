/**
 * The count badge: the number of a count helper, like "3" under "Lights on".
 * Gone at zero, unless `show_zero` keeps it.
 *
 * Built from Home Assistant's own `ha-badge` and `ha-state-icon`, like the
 * state badge, so it looks like the entity badge next to it. Selecting it
 * lists what counts: the helper keeps that in its `entities` attribute, and
 * Home Assistant's more info dialog only shows it as a line of entity IDs,
 * two screens deep. Each one in the list opens its own more info.
 *
 * While Home Assistant starts, the helper is unknown: no count yet, so no
 * badge either. Unavailable is shown: something is off with the helper.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, query, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import type {
  HassEntity,
  HomeAssistant,
  LocalizeFunc,
} from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineBadge } from "../registration";
import { fireTapAction, setShown } from "./common/cards";
import { countOf, countedEntities, isCountSensor } from "./count/count";
import { normalColour } from "./state-badge/colour";

const TAG = "spook-count-badge";

export interface CountBadgeConfig {
  type: string;
  /** The sensor of a count helper. */
  entity?: string;
  /** A name, or what the name picker of Home Assistant makes of one. */
  name?: unknown;
  icon?: string;
  /** Shown at zero too, instead of gone. */
  show_zero?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/** The options the entity badge of Home Assistant has words for itself. */
const CORE_FIELDS = new Set(["entity", "name", "icon"]);

class SpookCountBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the badge keeps following, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: CountBadgeConfig;

  @state() private _listOpen = false;

  @query("dialog") private _dialog?: HTMLDialogElement;

  private _translationsLanguage?: string;

  /** What the badge picker adds: the first count helper there is. */
  public static getStubConfig(
    hass: HomeAssistant,
    entities: string[] = [],
  ): Omit<CountBadgeConfig, "type"> {
    const candidates = entities.length ? entities : Object.keys(hass.states);
    const entity = candidates.find((entityId) => isCountSensor(hass, entityId));

    return { entity: entity ?? "" };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const key = (schema: FormField, part: "name" | "description") =>
      `count_badge.editor.${schema.name}.${part}`;

    return {
      schema: [
        {
          name: "entity",
          required: true,
          // The sensor alone: the binary sensor of the helper has no number.
          selector: {
            entity: {
              filter: { integration: "spook_count", domain: "sensor" },
            },
          },
        },
        {
          name: "name",
          selector: { entity_name: {} },
          context: { entity: "entity" },
        },
        {
          name: "icon",
          selector: { icon: {} },
          context: { icon_entity: "entity" },
        },
        { name: "show_zero", default: false, selector: { boolean: {} } },
      ],
      // The options the entity badge has too go by its words, translated
      // in every language Home Assistant speaks.
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        CORE_FIELDS.has(schema.name)
          ? undefined
          : localizeFunc(translationKey(key(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        CORE_FIELDS.has(schema.name)
          ? undefined
          : localizeFunc(translationKey(key(schema, "description"))) ||
            undefined,
    };
  }

  public setConfig(config: CountBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    if (config.entity !== undefined && typeof config.entity !== "string") {
      throw new Error("entity must be an entity ID");
    }
    if (config.icon !== undefined && typeof config.icon !== "string") {
      throw new Error("icon must be an icon, like mdi:lightbulb");
    }
    if (
      config.show_zero !== undefined &&
      typeof config.show_zero !== "boolean"
    ) {
      throw new Error("show_zero must be true or false");
    }

    this._config = config;
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._listOpen = false;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      this._loadTranslations();
    }

    setShown(this, "badge", this._shown());

    // Nothing to list once the badge is gone, like after the last light
    // went off while the list was open.
    if (!this._shown()) {
      this._listOpen = false;
    }
  }

  protected updated(): void {
    const dialog = this._dialog;
    if (dialog && this._listOpen && !dialog.open) {
      dialog.showModal();
    }
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    const hass = this.hass;
    const config = this._config;
    const stateObj = config.entity ? hass.states[config.entity] : undefined;

    if (!stateObj) {
      return html`
        <ha-badge .label=${config.entity} class="error">
          <ha-icon slot="icon" icon="mdi:alert-circle"></ha-icon>
          ${hass.localize("ui.badge.entity.not_found")}
        </ha-badge>
      `;
    }

    const name = hass.formatEntityName(stateObj, config.name);
    const count = countOf(stateObj);
    // A number needs no formatting of its own, but unavailable needs
    // Home Assistant's word for it.
    const content =
      count === undefined ? hass.formatEntityState(stateObj) : String(count);

    // A preview, like in the badge picker, shows what is there and does
    // nothing when pressed.
    const pressable = !this.preview;

    return html`
      <ha-badge
        .type=${pressable ? "button" : "badge"}
        .label=${name}
        .accessibleLabel=${name}
        @click=${pressable ? this._press : nothing}
        @keydown=${pressable ? this._pressByKey : nothing}
      >
        <ha-state-icon
          slot="icon"
          .hass=${hass}
          .stateObj=${stateObj}
          .icon=${config.icon}
        ></ha-state-icon>
        ${content}
      </ha-badge>
      ${this._listOpen ? this._renderList(stateObj, name) : nothing}
    `;
  }

  private _renderList(stateObj: HassEntity, name: string) {
    const hass = this.hass!;
    const collator = new Intl.Collator(hass.locale.language);
    const rows = (countedEntities(stateObj) ?? [])
      .map((entityId) => {
        const counted = hass.states[entityId];
        return {
          entityId,
          stateObj: counted,
          name: counted ? hass.formatEntityName(counted) : entityId,
          state: counted ? hass.formatEntityState(counted) : undefined,
        };
      })
      .sort((first, second) => collator.compare(first.name, second.name));

    return html`
      <dialog
        aria-labelledby="title"
        @close=${this._listClosed}
        @click=${this._clickOutside}
      >
        <header>
          <h2 id="title">${name}</h2>
          <button
            class="close"
            aria-label=${hass.localize("ui.common.close") || "Close"}
            @click=${this._closeList}
          >
            <ha-icon icon="mdi:close"></ha-icon>
          </button>
        </header>
        ${
          rows.length
            ? html`<ul>
                ${rows.map(
                  (row) => html`
                    <li>
                      <button
                        class="row"
                        @click=${() => this._moreInfo(row.entityId)}
                      >
                        ${
                          row.stateObj
                            ? html`<ha-state-icon
                                .hass=${hass}
                                .stateObj=${row.stateObj}
                                style=${styleMap({
                                  // Coloured by state, like a tile.
                                  color: normalColour(row.stateObj),
                                })}
                              ></ha-state-icon>`
                            : html`<ha-icon icon="mdi:help-circle"></ha-icon>`
                        }
                        <span class="name">${row.name}</span>
                        ${
                          row.state
                            ? html`<span class="state">${row.state}</span>`
                            : nothing
                        }
                      </button>
                    </li>
                  `,
                )}
              </ul>`
            : html`<p class="empty">
                ${localize(hass, "count_badge.nothing_counts")}
              </p>`
        }
        <footer>
          <button
            class="details"
            @click=${() => this._moreInfo(stateObj.entity_id)}
          >
            ${localize(hass, "count_badge.details")}
          </button>
        </footer>
      </dialog>
    `;
  }

  private _shown(): boolean {
    if (this.preview || !this.hass || !this._config) {
      return true;
    }

    const stateObj = this._config.entity
      ? this.hass.states[this._config.entity]
      : undefined;

    // A badge for an entity that is not there stays, and says so.
    if (!stateObj) {
      return true;
    }
    // Starting up: there is no count yet, so nothing to show.
    if (stateObj.state === "unknown") {
      return false;
    }

    const count = countOf(stateObj);
    return count === undefined || count > 0 || this._config.show_zero === true;
  }

  private _press = (): void => {
    const stateObj = this._config?.entity
      ? this.hass?.states[this._config.entity]
      : undefined;

    // Not a count helper, or one that lists nothing: Home Assistant's own
    // more info, like the entity badge.
    if (!stateObj || !countedEntities(stateObj)) {
      fireTapAction(this, {
        entity: this._config?.entity,
        tap_action: { action: "more-info" },
      });
      return;
    }

    this._listOpen = true;
  };

  // `ha-badge` is a button for the keyboard, but does not press itself.
  private _pressByKey = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();
    this._press();
  };

  /** Closes the list first: Home Assistant's dialog goes on top of the page. */
  private _moreInfo(entityId: string): void {
    this._closeList();
    fireTapAction(this, {
      entity: entityId,
      tap_action: { action: "more-info" },
    });
  }

  private _closeList = (): void => {
    this._dialog?.close();
    this._listOpen = false;
  };

  /** Escape closes the dialog by itself; this keeps the state in step. */
  private _listClosed = (): void => {
    this._listOpen = false;
  };

  /** A click on the backdrop lands on the dialog itself, not its content. */
  private _clickOutside = (event: MouseEvent): void => {
    if (event.target === event.currentTarget) {
      this._closeList();
    }
  };

  private _loadTranslations(): void {
    const hass = this.hass!;
    if (hass.language === this._translationsLanguage) {
      return;
    }

    this._translationsLanguage = hass.language;
    const language = hass.language;
    loadTranslations(hass).catch((error: unknown) => {
      console.error("Spook could not load its strings", error);

      // Asked again on the next update, rather than never.
      if (this._translationsLanguage === language) {
        this._translationsLanguage = undefined;
      }
    });
  }

  static styles = css`
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    ha-badge.error {
      --badge-color: var(--red-color);
    }
    dialog {
      box-sizing: border-box;
      width: min(400px, calc(100vw - 32px));
      max-height: min(560px, calc(100vh - 64px));
      padding: 0;
      border: none;
      border-radius: var(--ha-dialog-border-radius, 24px);
      background: var(
        --ha-dialog-surface-background,
        var(--mdc-theme-surface, var(--card-background-color, white))
      );
      color: var(--primary-text-color);
      box-shadow: var(--ha-card-box-shadow, 0 8px 32px rgb(0 0 0 / 30%));
    }
    dialog[open] {
      display: flex;
      flex-direction: column;
    }
    dialog::backdrop {
      background: var(--ha-dialog-scrim-color, rgb(0 0 0 / 32%));
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 16px 12px 8px 24px;
    }
    h2 {
      flex: 1;
      margin: 0;
      font-size: var(--ha-font-size-xl, 20px);
      font-weight: var(--ha-font-weight-normal, 400);
      line-height: var(--ha-line-height-condensed, 1.2);
    }
    button {
      font: inherit;
      color: inherit;
      background: none;
      border: none;
      cursor: pointer;
    }
    .close {
      display: flex;
      padding: 8px;
      border-radius: 50%;
      color: var(--secondary-text-color);
    }
    ul {
      flex: 1;
      overflow-y: auto;
      margin: 0;
      padding: 0 8px;
      list-style: none;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 16px;
      width: 100%;
      min-height: 48px;
      padding: 4px 16px;
      border-radius: 12px;
      text-align: start;
    }
    .row ha-icon {
      color: var(--state-icon-color, var(--secondary-text-color));
    }
    .name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .state {
      color: var(--secondary-text-color);
      white-space: nowrap;
    }
    .close:hover,
    .row:hover,
    .details:hover {
      background: var(--secondary-background-color, rgb(0 0 0 / 6%));
    }
    .close:focus-visible,
    .row:focus-visible,
    .details:focus-visible {
      outline: 2px solid var(--primary-color);
      outline-offset: -2px;
    }
    .empty {
      margin: 8px 24px 16px;
      color: var(--secondary-text-color);
    }
    footer {
      display: flex;
      justify-content: flex-end;
      padding: 8px 16px 16px;
    }
    .details {
      padding: 8px 16px;
      border-radius: 20px;
      color: var(--primary-color);
      font-weight: var(--ha-font-weight-medium, 500);
    }
  `;
}

export default defineBadge({
  tag: TAG,
  element: SpookCountBadge,
  name: "Count (Spook)",
  description:
    "The number of a count helper, like how many lights are on. Gone at zero. Select it to see what counts.",
  preview: true,
  documentationURL: "https://spook.boo/count-badge",
  // Offered for a count helper, when a badge is added from its entity.
  getEntitySuggestion: (hass, entityId) =>
    isCountSensor(hass, entityId)
      ? { config: { type: `custom:${TAG}`, entity: entityId } }
      : null,
});
