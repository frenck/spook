/**
 * The template badge: a badge whose icon, colour, text, label, picture and
 * whether it shows at all come from templates. For what rules on a state
 * cannot say, like "3 windows open" or a colour from two sensors.
 *
 * Home Assistant renders the templates, with its `render_template`
 * subscription, the one its Markdown card uses: anybody who may see a
 * dashboard may ask it, so the badge shows nothing a Markdown card on the
 * same dashboard could not. All fields go in one subscription, see
 * `template-badge/template.ts`. Home Assistant sends a new result whenever
 * something a template reads changes, and the badge follows. A dashboard
 * that goes away, or a view nobody looks at, stops the subscription. After
 * a lost connection, the connection subscribes again by itself.
 *
 * A template that fails shows nothing on a dashboard, not half a badge. In
 * the badge editor, the preview says what went wrong.
 *
 * Built from Home Assistant's own `ha-badge`, like the state badge, so it
 * looks like the entity badge next to it.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { styleMap } from "lit/directives/style-map.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineBadge } from "../registration";
import { fireAction, setShown } from "./common/cards";
import { cssColour } from "./state-badge/colour";
import {
  combinedTemplate,
  hasTemplate,
  isVisible,
  parseResult,
  plainValues,
  TEMPLATE_FIELDS,
  type TemplateValues,
} from "./template-badge/template";

const TAG = "spook-template-badge";

/** How long a press lasts before it is a hold, like Home Assistant's cards. */
const HOLD_TIME = 500;

/** An action, as a card's `tap_action` holds it. Home Assistant reads it. */
interface ActionConfig {
  action: string;
  [key: string]: unknown;
}

/**
 * The options of the badge. The names are the ones of Mushroom's template
 * badge where it has the same thing, so moving a badge over is changing its
 * type. `visible` is Spook's: Home Assistant itself has `visibility` on
 * every badge, its list of conditions.
 */
export interface TemplateBadgeConfig {
  type: string;
  /** What a tap opens, and `entity` in the templates. */
  entity?: string;
  /** `area` in the templates. */
  area?: string;
  icon?: string;
  color?: string;
  content?: string;
  label?: string;
  picture?: string;
  visible?: string;
  tap_action?: ActionConfig;
  hold_action?: ActionConfig;
}

/** What `render_template` sends: a result, or with `report_errors` an error. */
interface RenderMessage {
  result?: unknown;
  error?: string;
  level?: "ERROR" | "WARNING";
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/** The options Home Assistant's own badges have words for. */
const CORE_FIELDS = new Set([
  "entity",
  "tap_action",
  "hold_action",
  "interactions",
]);

// A key left blank in YAML is null, not missing.
const hasAction = (action?: ActionConfig | null): boolean =>
  action !== undefined && action !== null && action.action !== "none";

class SpookTemplateBadge extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the badge editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /**
   * Hidden by its own `visible` template, the badge keeps its subscription,
   * so it comes back by itself.
   */
  public connectedWhileHidden = true;

  @state() private _config?: TemplateBadgeConfig;

  /** What the fields rendered to. Undefined until the first result. */
  @state() private _values?: TemplateValues;

  /** What went wrong, shown in the editor's preview only. */
  @state() private _error?: string;

  /** What stops the subscription, once Home Assistant took it. */
  private _subscription?: Promise<() => Promise<void>>;

  /** What the running subscription asked for, so it is asked once. */
  private _subscribedTo?: string;

  private _holdTimer?: number;

  /** Set when a press became a hold, so the click after it is no tap. */
  private _held = false;

  private _translationsLanguage?: string;

  /** What the badge picker adds: a sensor with its state, and a ghost. */
  public static getStubConfig(
    hass: HomeAssistant,
    entities: string[] = [],
  ): Omit<TemplateBadgeConfig, "type"> {
    const candidates = entities.length ? entities : Object.keys(hass.states);
    const entity = candidates.find((entityId) =>
      entityId.startsWith("sensor."),
    );

    return {
      ...(entity ? { entity } : {}),
      icon: "mdi:ghost",
      content: entity
        ? "{{ states(entity, with_unit=True) }}"
        : "{{ now().strftime('%H:%M') }}",
    };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    const key = (schema: FormField, part: "name" | "description") =>
      `template_badge.editor.${schema.name}.${part}`;
    const template = (name: string) => ({ name, selector: { template: {} } });

    return {
      schema: [
        { name: "entity", selector: { entity: {} } },
        template("content"),
        template("label"),
        template("icon"),
        template("color"),
        template("picture"),
        template("visible"),
        { name: "area", selector: { area: {} } },
        {
          name: "interactions",
          type: "expandable",
          flatten: true,
          schema: [
            {
              name: "tap_action",
              selector: { ui_action: { default_action: "more-info" } },
              // So the action picker leaves out what this entity cannot do,
              // like toggling a sensor.
              context: { entity_id: "entity" },
            },
            {
              name: "hold_action",
              selector: { ui_action: { default_action: "none" } },
              context: { entity_id: "entity" },
            },
          ],
        },
      ],
      // The options every badge has go by Home Assistant's words,
      // translated in every language it speaks.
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

  public setConfig(config: TemplateBadgeConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }

    for (const field of ["entity", "area"] as const) {
      if (config[field] !== undefined && typeof config[field] !== "string") {
        throw new Error(`${field} must be text`);
      }
    }

    // A number or a yes in YAML is meant as text: `visible: false`.
    for (const field of TEMPLATE_FIELDS) {
      const value: unknown = config[field];
      if (
        value !== undefined &&
        value !== null &&
        !["string", "number", "boolean"].includes(typeof value)
      ) {
        throw new Error(`${field} must be text or a template`);
      }
    }

    // A hold that started on the old options does not run on the new ones.
    this._cancelHold();
    this._config = config;
  }

  public connectedCallback(): void {
    super.connectedCallback();
    this._subscribe();
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._unsubscribe();
    this._cancelHold();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      this._loadTranslations();
    }

    // A preview does nothing when pressed, not even a hold that started
    // just before the editor opened.
    if (changed.has("preview") && this.preview) {
      this._cancelHold();
    }

    setShown(this, "badge", this._shown());
  }

  // Not `PropertyValues<this>`: that one leaves out the private `_config`.
  protected updated(changed: PropertyValues): void {
    if (
      changed.has("hass") ||
      changed.has("preview") ||
      changed.has("_config")
    ) {
      this._subscribe();
    }
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    if (this.preview && this._error) {
      return html`
        <ha-badge
          class="error"
          .label=${localize(this.hass, "template_badge.error")}
        >
          <ha-icon slot="icon" icon="mdi:alert-circle"></ha-icon>
          <span class="message" title=${this._error}>${this._error}</span>
        </ha-badge>
      `;
    }

    const values = this._values;
    if (!values) {
      return nothing;
    }

    const { icon, picture, content, label } = values;
    const name = label || content || this._entityName();
    const pressable =
      !this.preview && (this._tapAction() !== undefined || this._holdAction());
    // Home Assistant's badge names only a button that is just an icon. One
    // that is no button, the icon names itself.
    const iconName = !content && !pressable ? name : undefined;

    return html`
      <ha-badge
        .type=${pressable ? "button" : "badge"}
        .label=${content ? label || undefined : undefined}
        .accessibleLabel=${name}
        .iconOnly=${!content}
        style=${styleMap({
          "--badge-color": values.color ? cssColour(values.color) : undefined,
        })}
        @click=${pressable ? this._press : nothing}
        @keydown=${pressable ? this._pressByKey : nothing}
        @pointerdown=${pressable ? this._startHold : nothing}
        @pointerup=${pressable ? this._cancelHold : nothing}
        @pointerleave=${pressable ? this._cancelHold : nothing}
        @pointercancel=${pressable ? this._cancelHold : nothing}
        @contextmenu=${
          pressable && this._holdAction() ? this._preventMenu : nothing
        }
      >
        ${
          picture
            ? html`<img slot="icon" src=${picture} alt=${iconName ?? ""} />`
            : icon
              ? html`<ha-icon
                  slot="icon"
                  .icon=${icon}
                  role=${ifDefined(iconName ? "img" : undefined)}
                  aria-label=${ifDefined(iconName)}
                ></ha-icon>`
              : nothing
        }
        ${content || nothing}
      </ha-badge>
    `;
  }

  /** The entity's name, for a screen reader on a badge with no text. */
  private _entityName(): string | undefined {
    const entityId = this._config?.entity;
    const stateObj = entityId ? this.hass?.states[entityId] : undefined;

    return stateObj ? this.hass!.formatEntityName(stateObj) : entityId;
  }

  private _shown(): boolean {
    if (this.preview || !this.hass || !this._config) {
      return true;
    }

    const values = this._values;
    // Nothing yet, or a template that never rendered: nothing to show.
    if (!values || !isVisible(values)) {
      return false;
    }

    // An empty badge is no badge.
    return Boolean(values.icon || values.picture || values.content);
  }

  /**
   * Asks Home Assistant to render the templates, unless it is rendering
   * exactly those already. Anything else running stops first.
   */
  private _subscribe(): void {
    const hass = this.hass;
    const config = this._config;
    if (!hass || !config || !this.isConnected) {
      return;
    }

    // Plain text needs no Home Assistant.
    if (!hasTemplate(config)) {
      this._unsubscribe();
      this._values = plainValues(config);
      this._error = undefined;
      return;
    }

    const message = {
      type: "render_template",
      template: combinedTemplate(config)!,
      variables: {
        config,
        user: hass.user?.name ?? "",
        // Empty rather than missing: a template that reads `entity` on a
        // badge without one renders, instead of failing on strict.
        entity: config.entity ?? "",
        area: config.area ?? "",
      },
      // Undefined variables fail, like in the Markdown card, so a typo
      // shows in the editor instead of rendering as nothing.
      strict: true,
      // Only the editor gets errors: Home Assistant compiles a template
      // fresh for each subscription that asks for them.
      report_errors: this.preview,
    };

    const subscribedTo = JSON.stringify(message);
    if (subscribedTo === this._subscribedTo) {
      return;
    }

    this._unsubscribe();
    this._subscribedTo = subscribedTo;

    // On a dashboard, what the old templates said goes: a new template that
    // fails says nothing, and would leave it showing for good. The editor
    // hears about a failure, and keeps the preview while somebody types.
    if (!this.preview) {
      this._values = undefined;
    }

    const subscription = hass.connection.subscribeMessage<RenderMessage>(
      (event) => {
        // The same question can be asked twice: a badge that leaves and
        // comes back before the old one is stopped. Only the newest answers.
        if (this._subscription !== subscription) {
          return;
        }

        if (event.error !== undefined) {
          // A warning, like a deprecated function, renders fine.
          if (event.level !== "WARNING") {
            this._error = event.error;
          }
          return;
        }

        const values = parseResult(event.result);
        if (!values) {
          this._error = localize(hass, "template_badge.not_a_mapping");
          return;
        }

        this._values = values;
        this._error = undefined;
      },
      message,
    );
    this._subscription = subscription;

    // Refused, like for a template that does not compile. Asked again only
    // once something changes: the same question gets the same answer.
    subscription.catch((error: unknown) => {
      if (this._subscription !== subscription) {
        return;
      }

      this._subscription = undefined;
      this._values = undefined;
      this._error =
        error instanceof Error
          ? error.message
          : String((error as { message?: unknown })?.message ?? error);
    });
  }

  private _unsubscribe(): void {
    const subscription = this._subscription;
    this._subscription = undefined;
    this._subscribedTo = undefined;

    // Gone already, like after a lost connection: nothing left to stop.
    subscription?.then((unsubscribe) => unsubscribe()).catch(() => undefined);
  }

  /** The tap action, or undefined when a tap does nothing. */
  private _tapAction(): ActionConfig | undefined {
    const config = this._config!;
    const action =
      config.tap_action ??
      (config.entity ? { action: "more-info" } : undefined);

    return hasAction(action) ? action : undefined;
  }

  private _holdAction(): boolean {
    return hasAction(this._config?.hold_action);
  }

  private _fire(action: "tap" | "hold"): void {
    const config = this._config!;
    fireAction(
      this,
      {
        entity: config.entity,
        tap_action: this._tapAction(),
        hold_action: config.hold_action,
      },
      action,
    );
  }

  private _press = (): void => {
    if (this._held) {
      this._held = false;
      return;
    }

    if (this._tapAction()) {
      this._fire("tap");
    }
  };

  // `ha-badge` is a button for the keyboard, but does not press itself.
  private _pressByKey = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();

    // A key cannot be held. On a badge that only has a hold action, the
    // key does that, or the keyboard could never reach it.
    if (!this._tapAction() && this._holdAction()) {
      this._fire("hold");
      return;
    }

    // A hold that ended off the badge sent no click to swallow, and must
    // not swallow this key instead.
    this._held = false;
    this._press();
  };

  private _startHold = (event: PointerEvent): void => {
    // The right button opens a menu, the middle one scrolls: neither holds.
    if (event.button !== 0) {
      return;
    }

    // A new press forgets the last hold, even one that ended off the badge
    // on options that had a hold action then.
    this._cancelHold();
    this._held = false;
    if (!this._holdAction()) {
      return;
    }

    this._holdTimer = window.setTimeout(() => {
      this._holdTimer = undefined;
      this._held = true;
      this._fire("hold");
    }, HOLD_TIME);
  };

  private _cancelHold = (): void => {
    if (this._holdTimer !== undefined) {
      window.clearTimeout(this._holdTimer);
      this._holdTimer = undefined;
    }
  };

  // A long press on a phone opens the browser's menu, over the hold.
  private _preventMenu = (event: Event): void => {
    event.preventDefault();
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
    .message {
      display: block;
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `;
}

export default defineBadge({
  tag: TAG,
  element: SpookTemplateBadge,
  name: "Template (Spook)",
  description:
    "A badge whose icon, color, text and visibility come from templates. One subscription per badge.",
  preview: true,
  documentationURL: "https://spook.boo/template-badge",
});
