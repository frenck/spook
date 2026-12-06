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
import { property, state } from "lit/decorators.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineBadge } from "../registration";
import { fireTapAction, setShown } from "./common/cards";
import { ListDialog, pressByKey, type ListContent } from "./common/list-dialog";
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

  private readonly _list = new ListDialog(this, () => this._listContent());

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

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      this._loadTranslations();
    }

    setShown(this, "badge", this._shown());

    // Nothing to list once the badge is gone, like after the last light
    // went off while the list was open, or the helper itself.
    const entity = this._config?.entity;
    const gone = !entity || !this.hass?.states[entity];
    if ((gone || !this._shown()) && this._list.open) {
      this._list.close();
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
        @keydown=${pressable ? pressByKey(this._press) : nothing}
      >
        <ha-state-icon
          slot="icon"
          .hass=${hass}
          .stateObj=${stateObj}
          .icon=${config.icon}
        ></ha-state-icon>
        ${content}
      </ha-badge>
    `;
  }

  /** The list it opens: what counts, each opening its own more info. */
  private _listContent(): ListContent {
    const hass = this.hass!;
    const stateObj = hass.states[this._config!.entity!];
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

    return {
      title: hass.formatEntityName(stateObj, this._config!.name),
      rows: rows.map((row) => ({
        key: row.entityId,
        icon: row.stateObj
          ? // Coloured by state, like a tile.
            { stateObj: row.stateObj, colour: normalColour(row.stateObj) }
          : { icon: "mdi:help-circle" },
        name: row.name,
        state: row.state,
        select: () => this._moreInfo(row.entityId),
      })),
      empty: localize(hass, "count_badge.nothing_counts"),
      footer: {
        label: localize(hass, "count_badge.details"),
        select: () => this._moreInfo(stateObj.entity_id),
      },
    };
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

    this._list.show();
  };

  private _moreInfo(entityId: string): void {
    fireTapAction(this, {
      entity: entityId,
      tap_action: { action: "more-info" },
    });
  }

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

  static styles = [
    css`
      :host {
        display: block;
      }
      :host([hidden]) {
        display: none;
      }
      ha-badge.error {
        --badge-color: var(--red-color);
      }
    `,
  ];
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
