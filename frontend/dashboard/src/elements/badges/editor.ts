/**
 * The editor of the badges card: its badges as a list, the way Home
 * Assistant's heading card edits its badges (`hui-heading-badges-editor`
 * and `hui-sub-element-editor` in the frontend).
 *
 * The list shows each badge by what it is about, moves one by dragging, and
 * adds an entity badge straight from an entity, or any other badge Spook or
 * somebody else made. Editing a badge opens its own editor in the place of
 * the list, with a back arrow, and its visibility conditions under it.
 *
 * Home Assistant's own badge dialogs are of no use here: they load with the
 * view, not with the card editor, and save the whole dashboard instead of
 * handing back a badge. Everything this uses of the frontend is what the
 * card editor itself loads. Without one of those, the editor carries on
 * with less: no dragging, or no visibility conditions outside the code
 * editor.
 */
import type { LitElement, PropertyValues, css, html, nothing } from "lit";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { loadTranslations, translationKey } from "@spook/shared/localize";
import type {
  ALIGNMENTS,
  BadgeConfig,
  BadgesCardConfig,
  asBadgeConfig,
  assertConfig,
  conditionsOf,
  loadHelpers,
  sameConfig,
} from "./helpers";

/**
 * What the editor needs of Lit and of the card, handed in by the bundle.
 * The editor is in a chunk of its own, loaded the first time somebody edits
 * the card: most people never do. Imported here, these would come from the
 * entry, and load a second copy of the whole bundle. See "A dashboard
 * element" in `frontend/README.md`.
 */
export interface EditorParts {
  LitElement: typeof LitElement;
  html: typeof html;
  css: typeof css;
  nothing: typeof nothing;
  loadTranslations: typeof loadTranslations;
  translationKey: typeof translationKey;
  loadHelpers: typeof loadHelpers;
  asBadgeConfig: typeof asBadgeConfig;
  conditionsOf: typeof conditionsOf;
  assertConfig: typeof assertConfig;
  sameConfig: typeof sameConfig;
  ALIGNMENTS: typeof ALIGNMENTS;
}

// Material Design Icons, the ones Home Assistant's own list uses.
const ICON_DRAG = "M21 11H3V9H21V11M21 13H3V15H21V13Z";
const ICON_EDIT =
  "M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z";
const ICON_REMOVE =
  "M19,4H15.5L14.5,3H9.5L8.5,4H5V6H19M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19Z";
const ICON_UP =
  "M13,20H11V8L5.5,13.5L4.08,12.08L12,4.16L19.92,12.08L18.5,13.5L13,8V20Z";
const ICON_DOWN =
  "M11,4H13V16L18.5,10.5L19.92,11.92L12,19.84L4.08,11.92L5.5,10.5L11,16V4Z";
const ICON_BACK =
  "M20,11V13H8L13.5,18.5L12.08,19.92L4.16,12L12.08,4.08L13.5,5.5L8,11H20Z";
const ICON_CODE =
  "M8,3A2,2 0 0,0 6,5V9A2,2 0 0,1 4,11H3V13H4A2,2 0 0,1 6,15V19A2,2 0 0,0 8,21H10V19H8V14A2,2 0 0,0 6,12A2,2 0 0,0 8,10V5H10V3M16,3A2,2 0 0,1 18,5V9A2,2 0 0,0 20,11H21V13H20A2,2 0 0,0 18,15V19A2,2 0 0,1 16,21H14V19H16V14A2,2 0 0,1 18,12A2,2 0 0,1 16,10V5H14V3H16Z";
const ICON_VISUAL =
  "M11 15H17V17H11V15M9 7H7V9H9V7M11 13H17V11H11V13M11 9H17V7H11V9M9 11H7V13H9V11M21 5V19C21 20.1 20.1 21 19 21H5C3.9 21 3 20.1 3 19V5C3 3.9 3.9 3 5 3H19C20.1 3 21 3.9 21 5M19 5H5V19H19V5M9 15H7V17H9V15Z";

/** How long a badge's code gets to load before its editor gives up on it. */
const LOAD_TIMEOUT_IN_MS = 2000;

/**
 * How long a type typed in YAML has to stay before its editor is looked
 * up. Every key typed is a type of its own, and looking one up makes a
 * badge of it, which the frontend complains about when it knows no such
 * type.
 */
export const TYPE_SETTLE_IN_MS = 400;

/** An editor Home Assistant draws itself, the way a badge describes it. */
interface ConfigForm {
  schema: unknown[];
  assertConfig?: (config: BadgeConfig) => void;
  computeLabel?: (
    schema: unknown,
    localize: LocalizeFunc,
  ) => string | undefined;
  computeHelper?: (
    schema: unknown,
    localize: LocalizeFunc,
  ) => string | undefined;
}

/** A badge's own editor element, as much of it as this talks to. */
interface ConfigElement extends HTMLElement {
  hass?: HomeAssistant;
  setConfig(config: BadgeConfig): void;
}

/** The static side of a badge: what makes its editor, and its first config. */
interface BadgeClass {
  getConfigElement?: () => ConfigElement | Promise<ConfigElement>;
  getConfigForm?: () => ConfigForm | Promise<ConfigForm>;
  getStubConfig?: (
    hass: HomeAssistant,
    entities: string[],
    entitiesFallback: string[],
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

/** What edits the open badge, once it is known, and the type it is for. */
type BadgeEditor = { type: string } & (
  | { kind: "element"; element: ConfigElement }
  | { kind: "form"; form: ConfigForm }
  | { kind: "none" }
);

/** A field of a form, as much of it as this reads. */
interface FormField {
  name: string;
}

/**
 * The tag of a badge type, the way the frontend makes it:
 * `custom:` taken off a badge of somebody else, `hui-` and `-badge` around
 * one of its own.
 */
const tagOf = (type: string): string =>
  type.startsWith("custom:") ? type.slice(7) : `hui-${type}-badge`;

/**
 * The class of a badge type. The frontend loads the code of most of its
 * own badges the first time one is made, so one is made to get it in. A
 * custom badge of a bundle that is not there never comes: given up on.
 */
const badgeClass = async (
  type: string,
  loadHelpers: EditorParts["loadHelpers"],
): Promise<BadgeClass | undefined> => {
  const tag = tagOf(type);

  if (!customElements.get(tag)) {
    (await loadHelpers().catch(() => undefined))?.createBadgeElement({ type });
    await Promise.race([
      customElements.whenDefined(tag),
      new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_IN_MS)),
    ]);
  }

  return customElements.get(tag) as BadgeClass | undefined;
};

/**
 * The label of a field a badge's form leaves to Home Assistant, the way
 * Home Assistant finds one: its generic word for that option, or the name.
 * See `hui-form-editor` in the frontend.
 */
const formLabel = (field: FormField, localize: LocalizeFunc): string =>
  localize(`ui.panel.lovelace.editor.card.generic.${field.name}`) ||
  field.name.charAt(0).toUpperCase() + field.name.slice(1).replace(/_/g, " ");

/** Stops an event of an editor inside this one from reaching the dialog. */
const keepInside = (event: Event): void => event.stopPropagation();

/**
 * Focuses a button just drawn. Home Assistant's icon button hands its focus
 * to the button inside it, which is only there once it drew itself.
 */
const focusDrawn = async (
  button: (HTMLElement & { updateComplete?: Promise<unknown> }) | null,
): Promise<void> => {
  await button?.updateComplete;
  button?.focus();
};

/** Makes the editor's class, out of what the bundle hands in. */
export const makeEditor = (parts: EditorParts): CustomElementConstructor => {
  const {
    LitElement,
    html,
    css,
    nothing,
    loadTranslations,
    translationKey,
    loadHelpers,
    asBadgeConfig,
    conditionsOf,
    assertConfig,
    sameConfig,
    ALIGNMENTS,
  } = parts;

  class SpookBadgesCardEditor extends LitElement {
    static properties = {
      hass: { attribute: false },
      _config: { state: true },
      _editing: { state: true },
      _badgeEditor: { state: true },
      _yaml: { state: true },
      _refused: { state: true },
      _localize: { state: true },
      _adding: { state: true },
      _changingType: { state: true },
      _notABadge: { state: true },
      _conditionsIgnored: { state: true },
    };

    public hass?: HomeAssistant;

    private _config?: BadgesCardConfig;

    /** The badge open in its own editor, by its place in the list. */
    private _editing?: number;

    private _badgeEditor?: BadgeEditor;

    // The open badge as it was opened or last edited here. Anything else in
    // its place came from the card's code editor.
    private _editingSeen?: BadgeConfig | string;

    /** The open badge is edited in YAML. */
    private _yaml = false;

    /** The visual editor of the open badge refused it, so it is in YAML. */
    private _refused = false;

    /** The `localize` with Spook's strings, once they loaded. */
    private _localize?: LocalizeFunc;

    // Emptied after every badge added, so the pickers are ready for the next.
    private _adding: Record<string, unknown> = {};

    private _translationsLanguage?: string;

    // Counts every request for a badge's editor. An editor that comes in
    // for an older one, after going back or opening another, is dropped.
    private _editorRequest = 0;

    // Set while a badge's editor element is handed a badge. What it says
    // then is about the badge it was handed, not a change.
    private _feeding = false;

    // The type typed in YAML, waiting to settle.
    private _typeTimer?: ReturnType<typeof setTimeout>;

    // The YAML says another type than the editor is for, and the editor of
    // that type is not in yet. Back to the visual editor waits for it.
    private _changingType = false;

    // What is in the YAML of the open badge is no badge.
    private _notABadge = false;

    // This frontend cannot read visibility conditions for a card, so the
    // card shows every badge, whatever its conditions say.
    private _conditionsIgnored = false;

    public setConfig(config: BadgesCardConfig): void {
      // What the card refuses, this cannot edit either. Thrown, Home
      // Assistant shows its code editor instead.
      assertConfig(config);
      this._config = config;

      // Changed in the code editor of the card, the open badge is gone or
      // another one. Its editor would hand back what it had before.
      if (
        this._editing !== undefined &&
        !sameConfig(config.badges[this._editing], this._editingSeen)
      ) {
        this._closeBadge();
      }
    }

    protected willUpdate(changed: PropertyValues<this>): void {
      const hass = this.hass;
      if (
        changed.has("hass") &&
        hass &&
        hass.language !== this._translationsLanguage
      ) {
        this._translationsLanguage = hass.language;
        loadTranslations(hass).then(
          (localize) => (this._localize = localize),
          () => (this._translationsLanguage = undefined),
        );
      }
    }

    protected updated(changed: PropertyValues<this>): void {
      if (changed.has("hass") && this._badgeEditor?.kind === "element") {
        this._badgeEditor.element.hass = this.hass;
      }
    }

    protected render() {
      if (!this.hass || !this._config) {
        return nothing;
      }

      return this._editing === undefined
        ? this._renderList()
        : this._renderBadge(this._editing);
    }

    private _renderList() {
      const badges = this._config!.badges;
      const sortable = Boolean(customElements.get("ha-sortable"));

      return html`
        <ha-form
          .hass=${this.hass}
          .data=${{ alignment: this._config!.alignment ?? "start" }}
          .schema=${[
            {
              name: "alignment",
              selector: {
                select: {
                  mode: "dropdown",
                  options: ALIGNMENTS.map((value) => ({
                    value,
                    label: this._text(`alignment.${value}`) || value,
                  })),
                },
              },
            },
          ]}
          .computeLabel=${(field: FormField) => this._text(`${field.name}.name`)}
          .computeHelper=${(field: FormField) =>
            this._text(`${field.name}.description`)}
          @value-changed=${this._alignmentChanged}
        ></ha-form>

        <h3>${this._text("badges.name")}</h3>
        ${
          badges.length
            ? html`<ha-sortable
                handle-selector=".handle"
                @item-moved=${this._badgeMoved}
              >
                <div class="badges">
                  ${badges.map((badge, index) =>
                    this._renderRow(asBadgeConfig(badge), index, sortable),
                  )}
                </div>
              </ha-sortable>`
            : html`<p class="hint">${this._text("badges.empty")}</p>`
        }

        <ha-form
          class="add"
          .hass=${this.hass}
          .data=${this._adding}
          .schema=${this._addSchema()}
          .computeLabel=${(field: FormField) => this._text(`${field.name}.name`)}
          @value-changed=${this._add}
        ></ha-form>
      `;
    }

    private _renderRow(badge: BadgeConfig, index: number, sortable: boolean) {
      const { primary, secondary, missing } = this._describe(badge);
      const last = this._config!.badges.length - 1;

      return html`
        <div class="badge ${missing ? "missing" : ""}">
          ${
            sortable
              ? html`<div class="handle">
                  <ha-svg-icon .path=${ICON_DRAG}></ha-svg-icon>
                </div>`
              : nothing
          }
          <div class="content">
            <span>${primary}</span>
            ${secondary ? html`<span class="secondary">${secondary}</span>` : nothing}
          </div>
          <ha-icon-button
            class="up"
            .label=${this._text("move_up")}
            .path=${ICON_UP}
            .disabled=${index === 0}
            @click=${() => this._step(index, -1)}
          ></ha-icon-button>
          <ha-icon-button
            class="down"
            .label=${this._text("move_down")}
            .path=${ICON_DOWN}
            .disabled=${index === last}
            @click=${() => this._step(index, 1)}
          ></ha-icon-button>
          <ha-icon-button
            class="edit"
            .label=${this._text("edit")}
            .path=${ICON_EDIT}
            @click=${() => this._editBadge(index)}
          ></ha-icon-button>
          <ha-icon-button
            class="remove"
            .label=${this._text("remove")}
            .path=${ICON_REMOVE}
            @click=${() => this._remove(index)}
          ></ha-icon-button>
        </div>
      `;
    }

    private _renderBadge(index: number) {
      const badge = asBadgeConfig(this._config!.badges[index]);
      const editor = this._badgeEditor;

      return html`
        <div class="header">
          <ha-icon-button
            class="back"
            .label=${this._text("back")}
            .path=${ICON_BACK}
            @click=${this._back}
          ></ha-icon-button>
          <span class="title">${this._describe(badge).primary}</span>
          <ha-icon-button
            .label=${this._text(this._yaml ? "visual_editor" : "code_editor")}
            .path=${this._yaml ? ICON_VISUAL : ICON_CODE}
            .disabled=${!editor || editor.kind === "none" || this._changingType}
            @click=${this._toggleYaml}
          ></ha-icon-button>
        </div>

        ${
          this._refused
            ? html`<p class="hint">${this._text("refused")}</p>`
            : nothing
        }
        ${this._renderBadgeEditor(badge, editor)}
        ${
          // In YAML, the conditions are in the YAML. A second place to
          // edit them would be overwritten by the next edit of the first.
          !editor || editor.kind === "none" || this._yaml
            ? nothing
            : this._renderVisibility(badge)
        }
      `;
    }

    private _renderBadgeEditor(badge: BadgeConfig, editor?: BadgeEditor) {
      if (this._yaml || editor?.kind === "none") {
        return html`
          ${
            editor?.kind === "none"
              ? html`<p class="hint">${this._text("no_visual_editor")}</p>`
              : nothing
          }
          <ha-yaml-editor
            .hass=${this.hass}
            .defaultValue=${badge}
            @value-changed=${this._yamlChanged}
            @keydown=${keepInside}
          ></ha-yaml-editor>
          ${
            this._notABadge
              ? html`<p class="error">${this._text("not_a_badge")}</p>`
              : nothing
          }
        `;
      }

      if (!editor) {
        return nothing;
      }

      if (editor.kind === "element") {
        return editor.element;
      }

      if (!editor.form.schema.length) {
        return html`<p class="hint">${this._text("no_options")}</p>`;
      }

      const localize = this.hass!.localize;
      return html`<ha-form
        .hass=${this.hass}
        .data=${badge}
        .schema=${editor.form.schema}
        .computeLabel=${(field: FormField) =>
          editor.form.computeLabel?.(field, localize) ||
          formLabel(field, localize)}
        .computeHelper=${(field: unknown) =>
          editor.form.computeHelper?.(field, localize)}
        @value-changed=${this._formChanged}
      ></ha-form>`;
    }

    /**
     * The visibility conditions, with the editor of the card dialog's own
     * Visibility tab. It edits a card, and a badge has its conditions in the
     * same place.
     */
    private _renderVisibility(badge: BadgeConfig) {
      const editor = customElements.get("hui-card-visibility-editor")
        ? html`<hui-card-visibility-editor
            .hass=${this.hass}
            .config=${{ ...badge, visibility: conditionsOf(badge) }}
            .entityId=${typeof badge.entity === "string" ? badge.entity : undefined}
            @value-changed=${this._visibilityChanged}
          ></hui-card-visibility-editor>`
        : html`<p class="hint">${this._text("visibility.unavailable")}</p>`;

      return html`
        <h3>${this._text("visibility.name")}</h3>
        <p class="hint">${this._text("visibility.description")}</p>
        ${
          this._conditionsIgnored
            ? html`<p class="hint">${this._text("visibility.not_read")}</p>`
            : nothing
        }
        ${editor}
      `;
    }

    /** The add pickers: an entity, or any other badge on the page. */
    private _addSchema() {
      const others = (window.customBadges ?? []).map((entry) => ({
        value: `custom:${entry.type}`,
        label: entry.name,
      }));

      return [
        { name: "add_entity", selector: { entity: {} } },
        ...(others.length
          ? [
              {
                name: "add_other",
                selector: { select: { mode: "dropdown", options: others } },
              },
            ]
          : []),
      ];
    }

    /** What a row says about a badge, and whether its entity is gone. */
    private _describe(badge: BadgeConfig) {
      const hass = this.hass!;
      const type = badge.type ?? "entity";
      const entityId = typeof badge.entity === "string" ? badge.entity : "";
      const stateObj = entityId ? hass.states[entityId] : undefined;
      const entityName =
        (stateObj?.attributes.friendly_name as string | undefined) || entityId;

      if (type !== "entity") {
        const listed = window.customBadges?.find(
          (entry) => `custom:${entry.type}` === type,
        );

        return {
          primary: listed?.name ?? type,
          secondary: entityName,
          missing: false,
        };
      }

      if (!entityId) {
        return {
          primary: this._text("entity"),
          secondary: this._text("no_entity"),
          missing: true,
        };
      }

      return {
        primary: entityName,
        secondary: stateObj ? entityId : this._text("entity_not_found"),
        missing: !stateObj,
      };
    }

    private _text(key: string): string {
      const localize = this._localize ?? this.hass!.localize;
      return localize(translationKey(`badges_card.editor.${key}`));
    }

    /** Hands the whole card config to Home Assistant, which saves it. */
    private _changed(config: BadgesCardConfig): void {
      this._config = config;
      this.dispatchEvent(
        new CustomEvent("config-changed", {
          detail: { config },
          bubbles: true,
          composed: true,
        }),
      );
    }

    private _setBadges(badges: (BadgeConfig | string)[]): void {
      this._changed({ ...this._config!, badges });
    }

    /**
     * Puts a changed badge in the place of the open one. An entity ID on its
     * own becomes a badge written out, the first time it is edited.
     */
    private _setBadge(badge: BadgeConfig): void {
      const badges = [...this._config!.badges];
      badges[this._editing!] = badge;
      this._editingSeen = badge;
      this._setBadges(badges);
    }

    private _alignmentChanged(event: CustomEvent): void {
      keepInside(event);
      const { alignment } = event.detail.value;
      const config = { ...this._config!, alignment };

      // Cleared, it is the default again: left out, like it started.
      if (!alignment) {
        delete config.alignment;
      }

      this._changed(config);
    }

    private _move(oldIndex: number, newIndex: number): void {
      const badges = [...this._config!.badges];
      badges.splice(newIndex, 0, badges.splice(oldIndex, 1)[0]);
      this._setBadges(badges);
    }

    private _badgeMoved(event: CustomEvent): void {
      keepInside(event);
      this._move(event.detail.oldIndex, event.detail.newIndex);
    }

    /**
     * Moves a badge one place up or down, for whoever does not drag. The
     * focus follows the badge, on the same button while it can still go
     * that way, on the other one once it is at the end.
     */
    private async _step(index: number, offset: -1 | 1): Promise<void> {
      const target = index + offset;
      this._move(index, target);
      await this.updateComplete;

      const row = this.renderRoot.querySelectorAll(".badge")[target];
      const same = row?.querySelector<HTMLElement & { disabled: boolean }>(
        offset < 0 ? ".up" : ".down",
      );
      const other = row?.querySelector<HTMLElement>(
        offset < 0 ? ".down" : ".up",
      );
      (same && !same.disabled ? same : other)?.focus();
    }

    private _remove(index: number): void {
      this._setBadges(this._config!.badges.filter((_, at) => at !== index));
    }

    private async _add(event: CustomEvent): Promise<void> {
      keepInside(event);
      const { add_entity: entity, add_other: type } = event.detail.value;
      this._adding = {};

      if (entity) {
        this._setBadges([
          ...this._config!.badges,
          { type: "entity", entity, show_name: true },
        ]);
        return;
      }

      if (!type) {
        return;
      }

      // Starts the way the badge picker starts one: with what the badge
      // suggests for itself, an entity it can show, like a sensor.
      const hass = this.hass!;
      const before = this._config;
      let badge: BadgeConfig = { type };
      try {
        // The badge picker of the frontend waits for it too.
        const stub = await (
          await badgeClass(type, loadHelpers)
        )?.getStubConfig?.(hass, [], Object.keys(hass.states));
        badge = { type, ...stub };
        badge.type = type;
      } catch (error) {
        console.error("Spook could not ask a badge how it starts", error);
      }

      // The card went to YAML meanwhile: nobody listens to this editor any
      // more, and what it would add would only put its list out of step.
      if (!this.isConnected) {
        return;
      }

      // Meanwhile, another badge may have been opened, or the list changed.
      // Added all the same, but opening it would take the person away from
      // what they are doing.
      const untouched =
        this._editing === undefined && sameConfig(this._config, before);

      this._setBadges([...this._config!.badges, badge]);
      if (untouched) {
        this._openBadge(this._config!.badges.length - 1);
      }
    }

    /** Opens a badge from its edit button, the focus on the way back. */
    private async _editBadge(index: number): Promise<void> {
      this._openBadge(index);
      await this.updateComplete;
      await focusDrawn(this.renderRoot.querySelector<HTMLElement>(".back"));
    }

    /** Back to the list, the focus on the edit button of that badge. */
    private async _back(): Promise<void> {
      const index = this._editing;
      this._closeBadge();
      await this.updateComplete;
      const row = this.renderRoot.querySelectorAll(".badge")[index!];
      await focusDrawn(row?.querySelector<HTMLElement>(".edit") ?? null);
    }

    /** Opens one badge in its own editor, in the place of the list. */
    private async _openBadge(index: number): Promise<void> {
      clearTimeout(this._typeTimer);
      this._changingType = false;
      this._editingSeen = this._config!.badges[index];
      const badge = asBadgeConfig(this._editingSeen);
      this._editing = index;
      this._badgeEditor = undefined;
      this._yaml = false;
      this._refused = false;
      this._notABadge = false;
      this._checkConditionsRead();

      const editor = await this._requestEditor(badge);
      if (!editor) {
        return;
      }

      this._badgeEditor = editor;
      if (editor.kind === "element" && !this._feed(badge)) {
        this._yaml = true;
        this._refused = true;
      }
    }

    /**
     * Whether the card can read the visibility conditions it edits. The
     * helpers of a frontend before Home Assistant 2027.1 have no
     * `subscribeVisibility`, and the card then shows the badge anyway. The
     * conditions stay editable: they work once Home Assistant is updated.
     */
    private _checkConditionsRead(): void {
      loadHelpers().then(
        (helpers) =>
          (this._conditionsIgnored = Boolean(
            helpers && !helpers.subscribeVisibility,
          )),
        // Helpers that fail to load say nothing about the conditions.
        () => undefined,
      );
    }

    /**
     * The editor of a badge, or nothing when it is no longer wanted by the
     * time it is loaded: gone back, another badge opened, or another type.
     */
    private async _requestEditor(
      badge: BadgeConfig,
    ): Promise<BadgeEditor | undefined> {
      const request = ++this._editorRequest;
      const editor = await this._makeBadgeEditor(badge);

      return request === this._editorRequest ? editor : undefined;
    }

    private async _makeBadgeEditor(badge: BadgeConfig): Promise<BadgeEditor> {
      const type = badge.type ?? "entity";

      try {
        const badgeType = await badgeClass(type, loadHelpers);

        if (badgeType?.getConfigElement) {
          const element = await badgeType.getConfigElement();
          element.hass = this.hass;

          // A badge's editor hands back the badge it made. That one is the
          // badge's, not the card's: kept from the dialog. One that is no
          // longer the open editor has nothing to say, nor one left behind
          // while the badge is in YAML.
          element.addEventListener("config-changed", (event) => {
            keepInside(event);
            const open = this._badgeEditor;
            if (
              !this._feeding &&
              !this._yaml &&
              open?.kind === "element" &&
              open.element === element
            ) {
              this._badgeEdited((event as CustomEvent).detail.config);
            }
          });
          return { type, kind: "element", element };
        }

        if (badgeType?.getConfigForm) {
          return { type, kind: "form", form: await badgeType.getConfigForm() };
        }
      } catch (error) {
        console.error("Spook could not load the editor of a badge", error);
      }

      return { type, kind: "none" };
    }

    /**
     * Hands the open badge to its editor element. False when the editor
     * refuses it, like core's editors do with an option they do not know.
     */
    private _feed(badge: BadgeConfig): boolean {
      if (this._badgeEditor?.kind !== "element") {
        return true;
      }

      this._feeding = true;
      try {
        this._badgeEditor.element.setConfig(badge);
        return true;
      } catch {
        return false;
      } finally {
        this._feeding = false;
      }
    }

    private _badgeEdited(badge: BadgeConfig): void {
      const current = asBadgeConfig(this._config!.badges[this._editing!]);

      // An editor that does not know about visibility conditions may leave
      // them out of what it hands back. They are kept.
      if (current.visibility !== undefined && !("visibility" in badge)) {
        badge = { ...badge, visibility: current.visibility };
      }

      this._setBadge(badge);

      // Home Assistant's own editors say what changed, and wait to be handed
      // the badge back before they show it: the options of a timestamp
      // only once a timestamp is picked. The dialog does the same.
      this._feed(badge);
    }

    private _formChanged(event: CustomEvent): void {
      keepInside(event);
      const editor = this._badgeEditor;
      const form = editor?.kind === "form" ? editor.form : undefined;
      const badge = event.detail.value as BadgeConfig;

      try {
        form?.assertConfig?.(badge);
      } catch {
        return;
      }

      this._setBadge(badge);
    }

    private _visibilityChanged(event: CustomEvent): void {
      keepInside(event);
      const badge = event.detail.value as BadgeConfig;
      this._setBadge(badge);
      this._feed(badge);
    }

    private _yamlChanged(event: CustomEvent): void {
      keepInside(event);
      const { value: written, isValid } = event.detail;

      // YAML that does not read yet is half typed: the YAML editor says so.
      if (!isValid) {
        return;
      }

      // An entity ID on its own is a badge, like in the card's own list.
      const isEntityId = typeof written === "string" && written.trim() !== "";
      const isBadge =
        isEntityId ||
        (Boolean(written) &&
          typeof written === "object" &&
          !Array.isArray(written));

      this._notABadge = !isBadge;
      if (!isBadge) {
        return;
      }

      const value: BadgeConfig = isEntityId ? asBadgeConfig(written) : written;
      this._setBadge(value);

      clearTimeout(this._typeTimer);
      const editor = this._badgeEditor;
      if (!editor) {
        return;
      }

      // An editor still loading is for a type the YAML no longer says,
      // even when it says the type of the editor there again.
      this._editorRequest++;

      const type = asBadgeConfig(value).type ?? "entity";
      this._changingType = editor.type !== type;
      if (this._changingType) {
        this._typeTimer = setTimeout(
          () => this._changeType(value),
          TYPE_SETTLE_IN_MS,
        );
      }
    }

    /**
     * Finds the editor of the type the YAML now says. The YAML stays, as
     * written: back to the visual editor is the person's choice, and only
     * when the new type has one.
     */
    private async _changeType(badge: BadgeConfig): Promise<void> {
      this._yaml = true;
      this._refused = false;

      const editor = await this._requestEditor(asBadgeConfig(badge));
      if (editor) {
        this._badgeEditor = editor;
        this._changingType = false;
      }
    }

    private _toggleYaml(): void {
      // Back to the visual editor only with a badge it takes.
      if (
        this._yaml &&
        !this._feed(asBadgeConfig(this._config!.badges[this._editing!]))
      ) {
        this._refused = true;
        return;
      }

      this._yaml = !this._yaml;
      this._refused = false;
      this._notABadge = false;
    }

    private _closeBadge(): void {
      clearTimeout(this._typeTimer);
      this._editorRequest++;
      this._changingType = false;
      this._editing = undefined;
      this._editingSeen = undefined;
      this._notABadge = false;
      this._badgeEditor = undefined;
      this._yaml = false;
      this._refused = false;
    }

    static styles = css`
      :host {
        display: block;
      }
      h3 {
        margin: var(--ha-space-6, 24px) 0 var(--ha-space-2, 8px);
        font-size: var(--ha-font-size-l, 16px);
        font-weight: var(--ha-font-weight-medium, 500);
      }
      .hint {
        margin: 0 0 var(--ha-space-2, 8px);
        color: var(--secondary-text-color);
        font-size: var(--ha-font-size-s, 12px);
      }
      .error {
        margin: var(--ha-space-2, 8px) 0 0;
        color: var(--error-color);
        font-size: var(--ha-font-size-s, 12px);
      }
      ha-sortable {
        display: block;
      }
      .badges {
        display: flex;
        flex-direction: column;
        gap: var(--ha-space-2, 8px);
      }
      .badge {
        display: flex;
        align-items: center;
      }
      .badge.missing {
        background-color: var(--ha-color-fill-warning-quiet-resting);
        border-radius: var(--ha-border-radius-sm, 4px);
      }
      .handle {
        cursor: grab;
        padding-inline-end: var(--ha-space-2, 8px);
      }
      .handle > * {
        pointer-events: none;
      }
      .content {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        min-height: var(--ha-space-12, 48px);
        justify-content: center;
        font-size: var(--ha-font-size-m, 14px);
      }
      .content span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .secondary {
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color);
      }
      .missing .secondary {
        color: var(--ha-color-on-warning-normal, var(--warning-color));
      }
      ha-icon-button {
        --ha-icon-button-size: var(--ha-space-9, 36px);
        color: var(--secondary-text-color);
      }
      .add {
        display: block;
        margin-top: var(--ha-space-4, 16px);
      }
      .header {
        display: flex;
        align-items: center;
        margin-bottom: var(--ha-space-4, 16px);
      }
      .title {
        flex: 1;
        font-size: var(--ha-font-size-l, 16px);
      }
    `;
  }

  return SpookBadgesCardEditor;
};
