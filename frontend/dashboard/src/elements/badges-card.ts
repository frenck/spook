/**
 * Badges: a row of badges, anywhere in a section.
 *
 * Home Assistant puts badges at the top of a view, and heading badges in
 * its heading card. This card holds any badge in the middle of a section:
 * Home Assistant's entity badge, Spook's badges, a badge of somebody else.
 * The row wraps on a narrow screen.
 *
 * Each badge is made by the frontend itself, with `createBadgeElement` from
 * the card helpers, so it behaves the way it does at the top of a view. The
 * card only does what the view does around a badge: hands it `hass`, says
 * whether it is a preview, and leaves it out while its visibility
 * conditions do not hold. A badge that hides itself, like Spook's at zero,
 * takes no room. When none is left, neither does the card.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  loadTranslations,
  localize,
  translationKey,
} from "@spook/shared/localize";
import { defineCard } from "../registration";
import {
  loadHelpers,
  type BadgeConfig,
  type BadgeElement,
  type CardHelpers,
  type ConditionEvaluation,
  type VisibilitySubscription,
} from "./badges/helpers";
import { setShown } from "./common/cards";

const TAG = "spook-badges-card";

const ALIGNMENTS = ["start", "center", "end"] as const;

type Alignment = (typeof ALIGNMENTS)[number];

export interface BadgesCardConfig {
  type: string;
  /**
   * The badges, written the way a view writes its own. An entity ID on its
   * own is the entity badge of that entity, like at the top of a view.
   */
  badges: (BadgeConfig | string)[];
  /** Where the row sits: `start` by default. */
  alignment?: Alignment;
}

/** One badge of the row, and what decides whether it shows. */
interface Slot {
  config: BadgeConfig;
  element: BadgeElement;
  /** What its visibility conditions say. `visible` without any. */
  conditions: ConditionEvaluation;
  subscription?: VisibilitySubscription;
  /** Stops listening to the element, once it is dropped or replaced. */
  listening: AbortController;
}

/** Why the card cannot make badges, and says so instead. */
type Problem = "no_helpers" | "load_failed";

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

// The `hass` of the card drawn last, for the editor: Home Assistant asks
// for the form without handing it one.
let latestHass: HomeAssistant | undefined;

// Said once a page, not once a badge.
let warnedAboutConditions = false;

// An entity ID on its own shows its name too, the way the frontend fills it
// in for a view: `ensureBadgeConfig` in `src/data/lovelace/config/badge.ts`.
const asBadgeConfig = (badge: BadgeConfig | string): BadgeConfig =>
  typeof badge === "string"
    ? { type: "entity", entity: badge, show_name: true }
    : badge;

// One condition written on its own counts, like the frontend's own badges
// take it: `dropInvalidConditions` wraps it in a list.
const conditionsOf = (config: BadgeConfig): unknown[] => {
  const { visibility } = config;
  if (Array.isArray(visibility)) {
    return visibility;
  }

  return visibility && typeof visibility === "object" ? [visibility] : [];
};

// Whether two configs are the same, value by value, to tell whether the
// badges changed. Not through JSON: it writes `.inf` and `-.inf` from YAML
// both as `null`, and anything written in their place can be mistaken for
// what a badge holds.
/** The frontend's error badge, in the place of a badge that broke. */
const errorBadge = (error: unknown, config: BadgeConfig): BadgeConfig => ({
  type: "error",
  error: error instanceof Error ? error.message : String(error),
  origConfig: config,
});

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const sameConfig = (one: unknown, other: unknown): boolean => {
  if (Object.is(one, other)) {
    return true;
  }

  if (Array.isArray(one) && Array.isArray(other)) {
    return (
      one.length === other.length &&
      one.every((item, index) => sameConfig(item, other[index]))
    );
  }

  if (
    typeof one !== "object" ||
    typeof other !== "object" ||
    one === null ||
    other === null ||
    Array.isArray(one) ||
    Array.isArray(other)
  ) {
    return false;
  }

  // YAML makes a date or a timestamp a `Date`, which has no keys to compare.
  if (one instanceof Date || other instanceof Date) {
    return (
      one instanceof Date &&
      other instanceof Date &&
      Object.is(one.getTime(), other.getTime())
    );
  }

  // Anything else that is no plain mapping is not compared by its keys:
  // taken as changed, which only makes the badges again.
  if (!isPlainObject(one) || !isPlainObject(other)) {
    return false;
  }

  const keys = Object.keys(one);
  return (
    keys.length === Object.keys(other).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(other, key) &&
        sameConfig(
          (one as Record<string, unknown>)[key],
          (other as Record<string, unknown>)[key],
        ),
    )
  );
};

const hasConditions = (config: BadgeConfig): boolean =>
  conditionsOf(config).length > 0;

class SpookBadgesCard extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  /** True in the card editor and while the dashboard is edited. */
  @property({ type: Boolean }) public preview = false;

  /** Hidden, the card keeps its badges, so it comes back by itself. */
  public connectedWhileHidden = true;

  @state() private _config?: BadgesCardConfig;

  @state() private _slots?: Slot[];

  /** Why no badges can be made, if they cannot. */
  @state() private _problem?: Problem;

  private _helpers?: CardHelpers;

  // Bumped on every new list of badges, so badges made for an older one,
  // after waiting for the helpers, are dropped.
  private _generation = 0;

  private _building = false;

  private _translationsLanguage?: string;

  /** What the card picker adds: badges of the entities it was handed. */
  public static getStubConfig(
    hass: HomeAssistant,
    entities: string[] = [],
  ): Omit<BadgesCardConfig, "type"> {
    const candidates = entities.length ? entities : Object.keys(hass.states);

    return {
      badges: candidates
        .slice(0, 3)
        .map((entity) => ({ type: "entity", entity })),
    };
  }

  /**
   * The editor, a form Home Assistant draws itself. No selector edits a
   * list of badges, so they are YAML in the form: what the object selector
   * shows without fields.
   */
  public static async getConfigForm() {
    const hass = latestHass;

    // The `localize` this resolves with has Spook's strings in it. The one
    // on `hass` does not yet, the first time, and the labels of the
    // alignment are fixed now.
    const localizeFunc = hass
      ? ((await loadTranslations(hass).catch(() => undefined)) ?? hass.localize)
      : undefined;

    const key = (schema: FormField, part: "name" | "description") =>
      `badges_card.editor.${schema.name}.${part}`;

    return {
      schema: [
        { name: "badges", required: true, selector: { object: {} } },
        {
          name: "alignment",
          default: "start",
          selector: {
            select: {
              mode: "dropdown",
              options: ALIGNMENTS.map((value) => ({
                value,
                label:
                  localizeFunc?.(
                    translationKey(`badges_card.editor.alignment.${value}`),
                  ) || value,
              })),
            },
          },
        },
      ],
      computeLabel: (schema: FormField, localize: LocalizeFunc) =>
        localize(translationKey(key(schema, "name"))),
      computeHelper: (schema: FormField, localize: LocalizeFunc) =>
        localize(translationKey(key(schema, "description"))) || undefined,
    };
  }

  public setConfig(config: BadgesCardConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    if (!Array.isArray(config.badges)) {
      throw new Error("badges must be a list of badges");
    }
    for (const badge of config.badges) {
      if (
        typeof badge !== "string" &&
        (typeof badge !== "object" || badge === null || Array.isArray(badge))
      ) {
        throw new Error("Each badge is a badge config or an entity ID");
      }
    }
    if (
      config.alignment !== undefined &&
      !ALIGNMENTS.includes(config.alignment)
    ) {
      throw new Error("alignment must be start, center or end");
    }

    // The editor hands over a new config on every change, the alignment
    // too. The badges are only made again when they changed.
    const badgesChanged = !sameConfig(config.badges, this._config?.badges);

    this._config = config;

    if (badgesChanged) {
      this._dropSlots();
    }
  }

  public getCardSize(): number {
    return 1;
  }

  /** In a section: the whole width, as high as the badges need. */
  public getGridOptions() {
    return { columns: 12, rows: "auto", min_columns: 3 };
  }

  public connectedCallback(): void {
    super.connectedCallback();

    // Back on the page, a card that could not load the helpers tries again.
    if (this._problem === "load_failed") {
      this._problem = undefined;
    }

    for (const slot of this._slots ?? []) {
      this._subscribe(slot);
    }
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();

    // Hidden views keep nothing open. Back on the page, they open again.
    for (const slot of this._slots ?? []) {
      this._unsubscribe(slot);
    }
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      latestHass = this.hass;
      this._loadTranslations();
    }

    if (this.hass && this._config && !this._slots && !this._problem) {
      this._build();
    }

    // Every badge gets the new `hass`, the way the view hands it to its
    // own. A badge decides itself whether that changes anything.
    if (changed.has("hass") || changed.has("preview")) {
      for (const slot of this._slots ?? []) {
        this._feed(slot);
        if (this.hass) {
          try {
            slot.subscription?.update(this.hass);
          } catch (error) {
            console.error("Spook could not read a badge's visibility", error);
            this._unsubscribe(slot);
            this._showRegardless(slot);
          }
        }
      }
    }

    setShown(this, "card", this._cardShown());
  }

  protected render() {
    if (!this.hass || !this._config) {
      return nothing;
    }

    if (this._problem) {
      return html`<ha-card class="error">
        <p>${localize(this.hass, `badges_card.${this._problem}`)}</p>
      </ha-card>`;
    }

    const slots = this._slots ?? [];
    const alignment = this._config.alignment ?? "start";
    const nothingShown = !slots.some((slot) => this._shown(slot));

    return html`
      <div class="badges ${alignment}">
        ${slots.map(
          (slot) =>
            html`<div
              class="badge"
              ?hidden=${!this._shown(slot)}
              ?inert=${this.preview}
            >
              ${this._kept(slot) ? slot.element : nothing}
            </div>`,
        )}
        ${
          this.preview && this._slots && nothingShown
            ? html`<p class="empty">
                ${localize(this.hass, "badges_card.empty")}
              </p>`
            : nothing
        }
      </div>
    `;
  }

  /**
   * Whether a badge shows. One that hid itself never does. In a preview,
   * every other one does, the way the view shows them while it is edited.
   */
  private _shown(slot: Slot): boolean {
    if (this._hidItself(slot)) {
      return false;
    }

    if (this.preview) {
      return true;
    }

    return !slot.config.disabled && slot.conditions === "visible";
  }

  /**
   * Whether a badge stays on the page. Left out by its conditions, the
   * view takes a badge off the page, unless it asks to stay connected.
   * One that hid itself stays: it has to be there to come back.
   */
  private _kept(slot: Slot): boolean {
    return (
      this._shown(slot) ||
      this._hidItself(slot) ||
      slot.element.connectedWhileHidden === true
    );
  }

  /**
   * Whether a badge hid itself. Most set `hidden`. The frontend's entity
   * filter badge sets `display: none` on itself instead, when nothing
   * passes its filter.
   */
  private _hidItself(slot: Slot): boolean {
    return (
      Boolean(slot.element.hidden) || slot.element.style.display === "none"
    );
  }

  /**
   * The card shows while one of its badges does, and always while it is
   * edited. Not before its badges are made: a row that is empty for a
   * moment is a gap in the section that closes again.
   */
  private _cardShown(): boolean {
    if (this.preview || this._problem) {
      return true;
    }

    return (this._slots ?? []).some((slot) => this._shown(slot));
  }

  private async _build(): Promise<void> {
    if (this._building) {
      return;
    }

    this._building = true;
    const generation = this._generation;
    let helpers: CardHelpers | undefined;
    let failed = false;
    try {
      helpers = this._helpers ?? (await loadHelpers());
    } catch (error) {
      console.error("Spook could not load the card helpers", error);
      failed = true;
    }
    this._building = false;

    // The badges changed while the helpers loaded: that list is built next.
    if (generation !== this._generation || !this._config) {
      this.requestUpdate();
      return;
    }

    if (!helpers) {
      this._problem = failed ? "load_failed" : "no_helpers";
      return;
    }

    this._helpers = helpers;
    this._slots = this._config.badges.map((badge) =>
      this._makeSlot(asBadgeConfig(badge)),
    );
  }

  private _makeSlot(config: BadgeConfig): Slot {
    const slot: Slot = {
      config,
      element: this._makeElement(config),
      conditions: "visible",
      listening: new AbortController(),
    };

    if (hasConditions(config)) {
      slot.conditions = "unknown";
    }

    this._listen(slot);
    this._feed(slot);
    this._subscribe(slot);

    return slot;
  }

  /**
   * Made by the frontend, so a badge type it does not know, or a config it
   * refuses, comes out as its own error badge instead of an exception.
   */
  private _makeElement(config: BadgeConfig): BadgeElement {
    try {
      return this._helpers!.createBadgeElement(config);
    } catch (error) {
      // What the frontend lets through: a badge that throws something that
      // is no error, like null, trips the frontend's own error handling.
      return this._helpers!.createBadgeElement(errorBadge(error, config));
    }
  }

  private _listen(slot: Slot): void {
    const element = slot.element;

    // The frontend holds on to an element of a custom badge that is not
    // defined yet, until it is. Dropped, the card stops listening to it.
    const signal = slot.listening.signal;

    // The entity filter badge hides itself without a word, through its own
    // style. Watched, so the row closes up, and opens again when it shows.
    const styleWatcher = new MutationObserver(() => this.requestUpdate());
    styleWatcher.observe(element, { attributeFilter: ["style", "hidden"] });
    signal.addEventListener("abort", () => styleWatcher.disconnect());

    // A badge that hides itself, or shows again, says so. The card draws
    // the row again, and goes when no badge is left.
    element.addEventListener(
      "badge-visibility-changed",
      (event) => {
        event.stopPropagation();
        this.requestUpdate();
      },
      { signal },
    );

    // A badge of a type that loads later, like the alert badge, becomes
    // itself once its code is in. It missed what it was handed before.
    element.addEventListener(
      "ll-upgrade",
      (event) => {
        event.stopPropagation();
        this._feed(slot);
        this.requestUpdate();
      },
      { once: true, signal },
    );

    // A custom badge defined after it was asked for, like one of another
    // card's bundle: the frontend asks to make it again, for real now.
    element.addEventListener(
      "ll-rebuild",
      (event) => {
        event.stopPropagation();
        this._replace(slot, slot.config);
      },
      { once: true, signal },
    );
  }

  /** Puts a new element in the place of a badge, made from this config. */
  private _replace(slot: Slot, config: BadgeConfig): void {
    slot.listening.abort();
    slot.listening = new AbortController();
    slot.element = this._makeElement(config);
    this._listen(slot);
    this._feed(slot);
    this.requestUpdate();
  }

  /**
   * Hands a badge what the view would hand it. A badge that throws on it
   * becomes an error badge, like in a view, and the others carry on.
   */
  private _feed(slot: Slot): void {
    try {
      if (this.hass) {
        slot.element.hass = this.hass;
      }
      slot.element.preview = this.preview;
    } catch (error) {
      this._replace(slot, errorBadge(error, slot.config));
    }
  }

  /**
   * Follows the visibility conditions of a badge. The frontend reads them,
   * the ones only the backend can answer too. A frontend without
   * `subscribeVisibility` cannot read them for a custom card: the badge
   * then shows, rather than being gone for a reason nobody can see.
   */
  private _subscribe(slot: Slot): void {
    if (
      !this.hass ||
      !this.isConnected ||
      slot.subscription ||
      !hasConditions(slot.config)
    ) {
      return;
    }

    const subscribeVisibility = this._helpers?.subscribeVisibility;
    if (!subscribeVisibility) {
      if (!warnedAboutConditions) {
        warnedAboutConditions = true;
        console.warn(
          "Spook's badges card cannot read visibility conditions on this Home Assistant, so it shows those badges",
        );
      }
      this._showRegardless(slot);
      return;
    }

    try {
      slot.subscription = subscribeVisibility(
        this.hass,
        conditionsOf(slot.config),
        (result) => {
          slot.conditions = result;
          this.requestUpdate();
        },
        typeof slot.config.entity === "string"
          ? { entity_id: slot.config.entity }
          : {},
      );
    } catch (error) {
      // One badge whose conditions cannot be read takes no other with it.
      console.error("Spook could not read a badge's visibility", error);
      this._showRegardless(slot);
    }
  }

  /** Shows a badge whatever its visibility conditions say. */
  private _showRegardless(slot: Slot): void {
    if (slot.conditions !== "visible") {
      slot.conditions = "visible";
      this.requestUpdate();
    }
  }

  private _unsubscribe(slot: Slot): void {
    slot.subscription?.unsubscribe();
    slot.subscription = undefined;

    // Unknown again until the backend answers, like a badge of the view.
    if (hasConditions(slot.config) && this._helpers?.subscribeVisibility) {
      slot.conditions = "unknown";
    }
  }

  private _dropSlots(): void {
    for (const slot of this._slots ?? []) {
      this._unsubscribe(slot);
      slot.listening.abort();
    }

    this._slots = undefined;
    this._problem = undefined;
    this._generation++;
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

  static styles = css`
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    .badges {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ha-space-2, 8px);
    }
    .center {
      justify-content: center;
    }
    .end {
      justify-content: flex-end;
    }
    .badge[hidden] {
      display: none;
    }
    .empty {
      margin: 0;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
    }
    .error p {
      margin: 0;
      padding: 16px;
      color: var(--error-color, #db4437);
    }
  `;
}

export default defineCard({
  tag: TAG,
  element: SpookBadgesCard,
  name: "Badges (Spook)",
  description:
    "A row of badges anywhere in a section: Home Assistant's own, Spook's and any other. Gone when none shows.",
  preview: true,
  documentationURL: "https://spook.boo/badges-card",
});
