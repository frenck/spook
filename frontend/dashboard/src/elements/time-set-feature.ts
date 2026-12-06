/**
 * Time set: the time an entity holds, under its tile, to change in place.
 * Home Assistant's own Date set feature changes the date. This one changes
 * the time, and leaves the date alone.
 *
 * - A `time` entity: `time.set_value`.
 * - An `input_datetime` helper with a time, with or without a date:
 *   `input_datetime.set_datetime`, given only the time.
 * - A `datetime` entity: `datetime.set_value`, in the time zone of who is
 *   looking. See `time-set/times.ts`.
 *
 * The time is a field per part, hours, minutes and seconds, plus AM or PM
 * when the person looking wants a 12 hour clock. Not a native time input:
 * the browser picks 12 or 24 hours for one of those by its own language,
 * and the profile in Home Assistant has no say. Not Home Assistant's own
 * time input either: it is not loaded on every dashboard, and it is drawn
 * as a form field, too tall for a tile.
 *
 * Nothing goes out while somebody types. The time is set when they press
 * Enter or the button, once.
 */
import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { property, queryAll, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, localize } from "@spook/shared/localize";
import { timeZoneOf, usesAmPm } from "@spook/shared/time";
import {
  contextEntity,
  defineCardFeature,
  type CardFeatureContext,
} from "../registration";
import {
  currentTime,
  dayPeriodsOf,
  kindOf,
  momentOf,
  needsDate,
  sameTime,
  timeCall,
  zoneName,
  type ClockTime,
} from "./time-set/times";

const TAG = "spook-time-set-feature";

// Icon from Material Design Icons.
const ICON_SET = "M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z";

export interface TimeSetFeatureConfig {
  type: string;
}

type PartName = "hours" | "minutes" | "seconds";

/** What is in the fields, until it is set. */
interface Draft {
  hours: string;
  minutes: string;
  seconds: string;
  pm: boolean;
}

/** One field, and the numbers it takes. */
interface Part {
  name: PartName;
  min: number;
  max: number;
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** What the fields show for a time, on a 12 or a 24 hour clock. */
const draftOf = (time: ClockTime | undefined, twelve: boolean): Draft => {
  if (!time) {
    return { hours: "", minutes: "", seconds: "", pm: false };
  }

  const hours = twelve ? time.hours % 12 || 12 : time.hours;
  return {
    hours: pad(hours),
    minutes: pad(time.minutes),
    seconds: pad(time.seconds),
    pm: time.hours >= 12,
  };
};

/** The time in the fields, if every field holds a number it can hold. */
const timeOf = (
  draft: Draft,
  parts: Part[],
  twelve: boolean,
): ClockTime | undefined => {
  const values: Partial<Record<PartName, number>> = {};

  for (const { name, min, max } of parts) {
    if (!/^\d{1,2}$/.test(draft[name])) {
      return undefined;
    }
    const value = Number(draft[name]);
    if (value < min || value > max) {
      return undefined;
    }
    values[name] = value;
  }

  const hours = values.hours!;
  return {
    hours: twelve ? (hours % 12) + (draft.pm ? 12 : 0) : hours,
    minutes: values.minutes!,
    seconds: values.seconds ?? 0,
  };
};

class SpookTimeSetFeature extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @property({ attribute: false }) public context?: CardFeatureContext;

  @state() private _config?: TimeSetFeatureConfig;

  // What was typed, until it is set. Nothing: the fields show the time the
  // entity holds.
  @state() private _draft?: Draft;

  @state() private _sending = false;

  @state() private _failed = false;

  @queryAll("input, .period") private _fields!: NodeListOf<HTMLElement>;

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  /** What the features editor adds when somebody picks this feature. */
  public static getStubConfig(): TimeSetFeatureConfig {
    return { type: `custom:${TAG}` };
  }

  public setConfig(config: TimeSetFeatureConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    // Another entity: what was typed was meant for the one before. A card
    // can hand over a new context for the same entity, and what was typed
    // for it stays.
    if (
      changed.has("context") &&
      changed.get("context")?.entity_id !== this.context?.entity_id
    ) {
      this._draft = undefined;
      this._failed = false;
    }

    if (!changed.has("hass") || !this.hass) {
      return;
    }

    // Loading them again is cheap, but asked on every state change of the
    // whole house it adds up.
    if (this.hass.language !== this._translationsLanguage) {
      this._translationsLanguage = this.hass.language;
      loadTranslations(this.hass).catch((error: unknown) => {
        console.error("Spook could not load its strings", error);
      });
    }
  }

  /** Everything a render, a key and a send need to agree on. */
  private _view() {
    const stateObj = contextEntity(this.hass!, this.context!);
    const kind = stateObj ? kindOf(stateObj) : undefined;
    if (!stateObj || !kind) {
      return undefined;
    }

    const timeZone = timeZoneOf(this.hass!);
    const twelve = usesAmPm(this.hass!.locale);
    const current = currentTime(stateObj, timeZone);
    const draft = this._draft ?? draftOf(current, twelve);

    // Seconds only for a time that has them. Most are on the minute, and a
    // field that always says 00 is one more to get past.
    const withSeconds =
      (current !== undefined && current.seconds !== 0) ||
      (this._draft !== undefined && Number(this._draft.seconds) > 0);

    const parts: Part[] = [
      { name: "hours", min: twelve ? 1 : 0, max: twelve ? 12 : 23 },
      { name: "minutes", min: 0, max: 59 },
      ...(withSeconds ? [{ name: "seconds" as const, min: 0, max: 59 }] : []),
    ];

    // A moment without its date cannot get a new time.
    const disabled =
      stateObj.state === "unavailable" || (needsDate(kind) && !current);

    return {
      stateObj,
      kind,
      timeZone,
      twelve,
      current,
      draft,
      parts,
      disabled,
      time: timeOf(draft, parts, twelve),
    };
  }

  protected render() {
    if (!this.hass || !this.context || !this._config) {
      return nothing;
    }

    const view = this._view();
    if (!view) {
      return nothing;
    }

    const {
      stateObj,
      kind,
      timeZone,
      twelve,
      current,
      draft,
      parts,
      disabled,
      time,
    } = view;

    const changed =
      this._draft !== undefined &&
      time !== undefined &&
      (!current || !sameTime(time, current));
    const canSet = !disabled && !this._sending && changed;
    const invalid =
      this._failed || (this._draft !== undefined && time === undefined);

    const periods = twelve ? dayPeriodsOf(this.hass.language) : undefined;
    const label = localize(this.hass, "time_set_feature.set");

    const fields = parts.map(
      (part, index) => html`
        ${index > 0 ? html`<span class="colon" aria-hidden="true">:</span>` : nothing}
        <input
          type="text"
          inputmode="numeric"
          autocomplete="off"
          enterkeyhint="done"
          maxlength="3"
          placeholder="--"
          data-part=${part.name}
          .value=${live(draft[part.name])}
          aria-label=${localize(this.hass!, `time_set_feature.${part.name}`)}
          aria-invalid=${invalid ? "true" : "false"}
          ?disabled=${disabled}
          ?readonly=${this._sending}
          @input=${this._typed}
          @keydown=${this._keydown}
          @focus=${this._focused}
          @blur=${this._left}
        />
      `,
    );

    // Named by what it shows, so a screen reader says which half of the
    // day is picked. What it is for goes in the title.
    const period = periods
      ? html`<button
          type="button"
          class="period"
          title=${localize(this.hass, "time_set_feature.period")}
          ?disabled=${disabled || this._sending}
          @click=${this._togglePeriod}
          @keydown=${this._keydown}
        >
          ${draft.pm ? periods.pm : periods.am}
        </button>`
      : nothing;

    // A moment is shown in a time zone, and says which, by its name on the
    // day of that moment: summer time in July, also when looked at in
    // December. A clock time has none to say.
    const zone =
      kind === "datetime"
        ? html`<span class="zone" title=${timeZone}>
            ${zoneName(timeZone, this.hass.language, momentOf(stateObj))}
          </span>`
        : nothing;

    return html`
      <form
        class=${invalid ? "invalid" : ""}
        aria-busy=${this._sending ? "true" : "false"}
        @submit=${this._submit}
        @click=${this._stop}
      >
        <div
          class="field ${disabled ? "disabled" : ""}"
          role="group"
          aria-label=${localize(this.hass, "time_set_feature.time")}
          @click=${this._fieldClicked}
        >
          ${periods?.first ? period : nothing} ${fields}
          ${periods?.first ? nothing : period} ${zone}
        </div>
        <button
          type="submit"
          class="set ${this._sending ? "sending" : ""}"
          title=${label}
          aria-label=${label}
          ?disabled=${!canSet}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            ${svg`<path d=${ICON_SET}></path>`}
          </svg>
        </button>
      </form>
    `;
  }

  /** The tile under it has a tap action of its own. */
  private _stop(event: Event): void {
    event.stopPropagation();
  }

  /** A tap next to the numbers starts at the hours. */
  private _fieldClicked(event: Event): void {
    if (event.target === event.currentTarget) {
      this._fields[0]?.focus();
    }
  }

  /** The draft to change: what was typed, or what the entity holds. */
  private _startDraft(): Draft {
    return { ...this._view()!.draft };
  }

  private _partOf(element: HTMLElement): Part | undefined {
    const name = element.dataset.part as PartName | undefined;
    return this._view()?.parts.find((part) => part.name === name);
  }

  private _typed(event: InputEvent): void {
    const input = event.target as HTMLInputElement;
    const part = this._partOf(input);
    if (!part) {
      return;
    }

    // Digits only, the last two: typing on in a full field rolls on, like
    // the time fields of a browser do.
    const digits = input.value.replace(/\D/g, "").slice(-2);
    this._draft = { ...this._startDraft(), [part.name]: digits };
    this._failed = false;

    // Done with this one when no digit more could fit: two of them, or one
    // that no second digit could follow, like a 7 for the hours.
    if (digits.length === 2 || Number(digits) * 10 > part.max) {
      this._move(input, 1);
    }
  }

  private _keydown(event: KeyboardEvent): void {
    const element = event.currentTarget as HTMLElement;

    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        this._step(element, event.key === "ArrowUp" ? 1 : -1);
        return;

      case ":":
      case ".":
        event.preventDefault();
        this._move(element, 1);
        return;

      case "Backspace":
        // On an empty field, back to the one before, like a browser does.
        if (element instanceof HTMLInputElement && element.value === "") {
          event.preventDefault();
          this._move(element, -1);
        }
        return;

      case "Enter":
        // The last digit moves on to AM or PM, and Enter there would switch
        // it. Enter sets the time, from whichever part it is pressed in.
        if (element.classList.contains("period")) {
          event.preventDefault();
          element.closest("form")?.requestSubmit();
        }
        return;

      case "Escape":
        // Back to the time the entity holds. Not while it is on its way:
        // if it fails, the time has to be there to try again.
        if (this._draft !== undefined && !this._sending) {
          event.stopPropagation();
          this._draft = undefined;
          this._failed = false;
        }
        return;
    }

    // A and P pick the half of the day, from any field.
    const key = event.key.toLowerCase();
    if (this._view()?.twelve && (key === "a" || key === "p")) {
      event.preventDefault();
      if (this._sending) {
        return;
      }
      this._draft = { ...this._startDraft(), pm: key === "p" };
      this._failed = false;
    }
  }

  /** The arrow keys count a field up or down, round the clock. */
  private _step(element: HTMLElement, by: 1 | -1): void {
    // On its way: what is sent stays what the fields show.
    if (this._sending) {
      return;
    }

    const draft = this._startDraft();
    this._failed = false;

    if (element.classList.contains("period")) {
      this._draft = { ...draft, pm: !draft.pm };
      return;
    }

    const part = this._partOf(element);
    if (!part) {
      return;
    }

    const now = Number(draft[part.name]);
    const size = part.max - part.min + 1;
    const next =
      draft[part.name] === ""
        ? part.min
        : ((((now - part.min + by) % size) + size) % size) + part.min;
    this._draft = { ...draft, [part.name]: pad(next) };
  }

  private _togglePeriod(): void {
    if (this._sending) {
      return;
    }

    const draft = this._startDraft();
    this._draft = { ...draft, pm: !draft.pm };
    this._failed = false;
  }

  /** Focuses the field next to this one, and selects what it holds. */
  private _move(from: HTMLElement, by: 1 | -1): void {
    const fields = [...this._fields];
    const next = fields[fields.indexOf(from) + by];
    if (!next) {
      return;
    }
    next.focus();
    if (next instanceof HTMLInputElement) {
      next.select();
    }
  }

  /** Typing over a field replaces what it holds, like a browser's do. */
  private _focused(event: FocusEvent): void {
    (event.target as HTMLInputElement).select();
  }

  /** A field left with one digit in it gets its zero in front. */
  private _left(event: FocusEvent): void {
    const input = event.target as HTMLInputElement;
    const part = this._partOf(input);
    if (!part || this._draft === undefined) {
      return;
    }
    if (/^\d$/.test(this._draft[part.name])) {
      this._draft = {
        ...this._draft,
        [part.name]: pad(Number(this._draft[part.name])),
      };
    }
  }

  private async _submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();

    const view = this._view();
    if (!view || view.disabled || this._sending || !this._draft || !view.time) {
      return;
    }
    if (view.current && sameTime(view.time, view.current)) {
      return;
    }

    const call = timeCall(view.stateObj, view.time, view.timeZone);
    if (!call) {
      return;
    }

    this._sending = true;
    this._failed = false;

    try {
      // A failure shows in a toast by itself, translated: Home Assistant
      // does that for every action a card performs.
      await this.hass!.callService(call.domain, call.service, call.data, {
        entity_id: view.stateObj.entity_id,
      });
    } catch {
      // What was typed stays, to try again or to fix.
      this._failed = true;
      return;
    } finally {
      this._sending = false;
    }

    // The fields show the entity's time again, the new one.
    this._draft = undefined;
  }

  static styles = css`
    :host {
      display: block;
      container-type: inline-size;
    }
    form {
      display: flex;
      gap: var(--feature-button-spacing, 12px);
      height: var(--feature-height, 42px);
      margin: 0;
    }
    /* Drawn like Home Assistant's own control buttons, from the same
       variables a card hands its features. */
    .field,
    .set {
      position: relative;
      z-index: 0;
      border-radius: var(--feature-border-radius, 12px);
      overflow: hidden;
      transition: box-shadow 180ms ease-in-out;
    }
    .field::before,
    .set::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      background-color: var(--disabled-color);
      opacity: 0.2;
      pointer-events: none;
      transition: opacity 180ms ease-in-out;
    }
    .field {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: center;
      padding: 0 8px;
      cursor: text;
      color: var(--primary-text-color);
      font-family: var(--ha-font-family-body);
      /* At 16px and up, a phone does not zoom in on the fields. */
      font-size: max(16px, var(--ha-font-size-m, 14px));
      font-variant-numeric: tabular-nums;
    }
    .field.disabled {
      cursor: not-allowed;
      color: var(--disabled-text-color);
    }
    .field:focus-within {
      box-shadow: 0 0 0 2px var(--feature-color, var(--primary-color));
    }
    .invalid .field,
    .invalid .field:focus-within {
      box-shadow: 0 0 0 2px var(--error-color);
    }
    input,
    .period {
      height: 32px;
      margin: 0;
      padding: 0 2px;
      border: none;
      border-radius: 6px;
      background: none;
      color: inherit;
      font: inherit;
      outline: none;
    }
    input {
      width: 2.4ch;
      text-align: center;
      caret-color: transparent;
    }
    input::placeholder {
      color: var(--secondary-text-color);
      opacity: 1;
    }
    input:focus,
    .period:focus-visible {
      background-color: color-mix(
        in srgb,
        var(--feature-color, var(--primary-color)) 20%,
        transparent
      );
    }
    input:disabled {
      cursor: not-allowed;
    }
    .colon {
      padding: 0 1px;
    }
    .period {
      margin-inline: 4px;
      padding: 0 6px;
      cursor: pointer;
      -webkit-tap-highlight-color: transparent;
    }
    .period:disabled {
      cursor: not-allowed;
    }
    .zone {
      margin-inline-start: auto;
      padding-inline-start: 8px;
      overflow: hidden;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s, 12px);
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .set {
      flex: none;
      width: var(--feature-height, 42px);
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0;
      padding: 0;
      border: none;
      background: none;
      color: var(--feature-color, var(--primary-color));
      cursor: pointer;
      outline: none;
      -webkit-tap-highlight-color: transparent;
    }
    .set:hover:not(:disabled)::before {
      opacity: 0.3;
    }
    .set:focus-visible {
      box-shadow: 0 0 0 2px var(--feature-color, var(--secondary-text-color));
    }
    .set:disabled {
      cursor: not-allowed;
      color: var(--disabled-text-color);
    }
    svg {
      width: 20px;
      height: 20px;
      fill: currentColor;
    }
    /* On its way: the icon breathes, until Home Assistant answers. */
    .sending svg {
      animation: sending 900ms ease-in-out infinite alternate;
    }
    @keyframes sending {
      to {
        opacity: 0.3;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .sending svg {
        animation: none;
        opacity: 0.5;
      }
    }
    /* A tile half a section wide on a phone. Hours, minutes, seconds and
       AM or PM still have to fit, so everything around them gives way. The
       font stays: under 16px, a phone zooms in on the field. */
    @container (max-width: 220px) {
      form {
        gap: 6px;
      }
      .field {
        padding: 0 4px;
      }
      input {
        width: 2ch;
        padding: 0 1px;
      }
      .colon {
        padding: 0;
      }
      .period {
        margin-inline: 2px;
        padding: 0 2px;
      }
      .set {
        width: 32px;
      }
    }
  `;
}

export default defineCardFeature({
  tag: TAG,
  element: SpookTimeSetFeature,
  name: "Set time (Spook)",
  // Nothing to set: no editor.
  configurable: false,
  // A tile of an entity that holds a time. A helper with only a date is
  // left to Home Assistant's own Date set feature.
  isSupported: (hass, context) => {
    const stateObj = contextEntity(hass, context);
    return Boolean(stateObj && kindOf(stateObj));
  },
});
