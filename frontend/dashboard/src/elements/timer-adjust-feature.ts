/**
 * Timer adjust: buttons under the tile of a timer, to add time to it or to
 * take time off while it runs, through Home Assistant's `timer.change`.
 *
 * No start, pause or cancel, and no progress bar: those are Home
 * Assistant's own. Its "Timer actions" feature starts, pauses and cancels,
 * and its frontend has a "Timer progress" feature on the way. Both sit on
 * the same tile as this one. What it does not have is a way to change a
 * timer that is running. That is this one.
 *
 * `timer.change` only takes a running timer, so the buttons are off while it
 * is paused or idle. A button that would be refused, or that would finish
 * the timer by taking off more than is left, is off too, and says why on
 * hover. A timer changes between those cases without a state change, just
 * by time passing, so the feature looks again at the moment the first button
 * would. Not every second: nothing else on it moves.
 *
 * Next to the buttons, the time the timer ends at, while it runs. That
 * moves with a change, not with time passing: it is read from the state,
 * and drawn again when the state is.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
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
import {
  contextEntity,
  defineCardFeature,
  type CardFeatureContext,
} from "../registration";
import {
  ADJUSTMENT_CHOICES,
  DEFAULT_ADJUSTMENTS,
  durationToSeconds,
  formatAdjustment,
  nextTurn,
  refusalOf,
  usableAdjustments,
  type Adjustment,
  type Refusal,
} from "./timer-adjust/adjustments";
import { formatUntil } from "./automation-actions/until";

const TAG = "spook-timer-adjust-feature";

// A browser fires a longer timeout at once. Waiting this long at most, the
// feature plans the next look again when it fires.
const LONGEST_WAIT_MS = 2 ** 31 - 1;

// A timeout can fire a hair early. Looking again a little after the moment
// makes sure the button has changed by then.
const AFTER_THE_MOMENT_MS = 50;

export interface TimerAdjustFeatureConfig {
  type: string;
  /** Offered to add, or with a `-` to take off, as `HH:MM:SS`. */
  adjustments?: string[];
  /** The time the timer ends at, next to the buttons. On when left out. */
  show_end_time?: boolean;
}

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

const isTimer = (entityId: string | undefined): boolean =>
  entityId?.startsWith("timer.") ?? false;

class SpookTimerAdjustFeature extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @property({ attribute: false }) public context?: CardFeatureContext;

  @state() private _config?: TimerAdjustFeatureConfig;

  private _lookAgain?: ReturnType<typeof setTimeout>;

  // The clock the buttons were last drawn by. The next look is planned from
  // it: a moment that passed since is still one the buttons have to catch up
  // with.
  private _drawnAt = 0;

  // Changes go to Home Assistant one at a time. A press waits here while
  // the one before it is on its way, and is judged when its turn comes, by
  // a state of the timer that has the one before it in.
  @state() private _waiting: Adjustment[] = [];

  // The change on its way: sent, and not in the timer's state yet. Which
  // state it was sent from tells when it is: the next one.
  @state() private _sent?: { adjustment: Adjustment; from?: string };

  // The language Spook's strings were last loaded for.
  private _translationsLanguage?: string;

  /** What the features editor adds when somebody picks this feature. */
  public static getStubConfig(): TimerAdjustFeatureConfig {
    return { type: `custom:${TAG}`, adjustments: [...DEFAULT_ADJUSTMENTS] };
  }

  /** The editor, a form Home Assistant draws itself. */
  public static getConfigForm() {
    // The language Home Assistant shows, which it writes on the page.
    const language = document.documentElement.lang || "en";
    const field = (schema: FormField, part: "name" | "description") =>
      `timer_adjust_feature.editor.${schema.name}.${part}`;

    return {
      schema: [
        {
          name: "adjustments",
          selector: {
            select: {
              multiple: true,
              mode: "list",
              options: ADJUSTMENT_CHOICES.map((duration) => ({
                value: duration,
                label: formatAdjustment(
                  language,
                  durationToSeconds(duration)!,
                  "long",
                ),
              })),
            },
          },
        },
        // On unless switched off, so the switch starts on too.
        { name: "show_end_time", default: true, selector: { boolean: {} } },
      ],
      computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "name"))),
      computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
        localizeFunc(translationKey(field(schema, "description"))),
    };
  }

  public setConfig(config: TimerAdjustFeatureConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  public connectedCallback(): void {
    super.connectedCallback();
    // Back on the page: the buttons may have changed while it was away, and
    // `updated` sets up the next look.
    this.requestUpdate();

    // What was on its way may have shown in the state while it was away.
    if (this.hass && this._sent && this._timerState() !== this._sent.from) {
      this._sendNext();
    }
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this._lookAgain);
    this._lookAgain = undefined;

    // Off the page, what waits is forgotten. What was sent arrives anyway,
    // and counts until the state shows it: back on the page before that,
    // a press is judged with it.
    this._waiting = [];
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    // A card can hand over a new context for the same timer. Only another
    // timer makes what was pressed meant for the one before.
    if (
      changed.has("context") &&
      changed.get("context")?.entity_id !== this.context?.entity_id
    ) {
      this._waiting = [];
      this._sent = undefined;
    }

    if (!changed.has("hass") || !this.hass) {
      return;
    }

    if (this._sent && this._timerState() !== this._sent.from) {
      this._sendNext();
    }

    // Loading them again is cheap, but asked on every state change of the
    // whole house it adds up.
    if (this.hass.language !== this._translationsLanguage) {
      const language = this.hass.language;
      this._translationsLanguage = language;
      loadTranslations(this.hass).catch((error: unknown) => {
        console.error("Spook could not load its strings", error);

        // Asked again on the next update, rather than never.
        if (this._translationsLanguage === language) {
          this._translationsLanguage = undefined;
        }
      });
    }
  }

  /** What tells one state of the timer from the next. */
  private _timerState(): string | undefined {
    const stateObj = contextEntity(this.hass!, this.context ?? {});
    return stateObj
      ? `${stateObj.state} ${String(stateObj.attributes.finishes_at)}`
      : undefined;
  }

  protected render() {
    if (!this.hass || !this.context || !this._config) {
      return nothing;
    }

    const stateObj = contextEntity(this.hass, this.context);
    if (!stateObj || !isTimer(stateObj.entity_id)) {
      return nothing;
    }

    const now = Date.now();
    this._drawnAt = now;
    const version = this.hass.config.version;

    const adjustments = usableAdjustments(this._config.adjustments);

    return html`
      <div class="row">
        <div class="buttons" style="--buttons: ${adjustments.length}">
          ${adjustments.map((adjustment) =>
            this._button(
              adjustment,
              refusalOf(stateObj, adjustment, now, version, this._takingOff()),
            ),
          )}
        </div>
        ${this._config.show_end_time === false ? nothing : this._endsAt(stateObj)}
      </div>
    `;
  }

  /**
   * When a running timer ends: "Ends at 14:35", with the day when that is
   * not today. Paused or idle, nothing: a paused timer has no end, and the
   * tile says how much is left already.
   */
  private _endsAt(stateObj: HassEntity) {
    const finishesAt = stateObj.attributes.finishes_at;
    if (stateObj.state !== "active" || typeof finishesAt !== "string") {
      return nothing;
    }

    const end = new Date(finishesAt);
    if (Number.isNaN(end.getTime())) {
      return nothing;
    }

    const time = formatUntil(this.hass!, end);
    const text = localize(this.hass!, "timer_adjust_feature.ends_at", {
      time,
    });

    return html`
      <time class="ends-at" datetime=${finishesAt} title=${text}>
        <span class="text">${text}</span>
        <span class="narrow">${time}</span>
      </time>
    `;
  }

  protected updated(): void {
    this._planNextLook();
  }

  private _button(adjustment: Adjustment, refusal: Refusal | undefined) {
    const language = this.hass!.language;
    const label = localize(
      this.hass!,
      `timer_adjust_feature.${adjustment.seconds < 0 ? "take_off" : "add"}`,
      {
        duration: formatAdjustment(language, adjustment.seconds, "long", false),
      },
    );
    // Why it is off, on hover, where it says what it does while it is on.
    // Unavailable says so on the tile already.
    const title =
      refusal && refusal !== "unavailable"
        ? localize(this.hass!, `timer_adjust_feature.refused.${refusal}`)
        : label;

    return html`
      <button
        type="button"
        title=${title}
        aria-label=${label}
        ?disabled=${Boolean(refusal)}
        @click=${(event: Event) => {
          // The tile under it has a tap action of its own.
          event.stopPropagation();
          this._change(adjustment);
        }}
      >
        <span class="text">
          ${formatAdjustment(language, adjustment.seconds, "short")}
        </span>
        <span class="narrow">
          ${formatAdjustment(language, adjustment.seconds, "narrow")}
        </span>
      </button>
    `;
  }

  /**
   * Looks again the moment a button would change between on and off. Only
   * while the timer runs and the feature is on the page: a timer that is
   * paused or idle only changes by a state change, and that draws it anyway.
   */
  private _planNextLook(): void {
    clearTimeout(this._lookAgain);
    this._lookAgain = undefined;

    if (!this.isConnected || !this.hass || !this.context || !this._config) {
      return;
    }

    const stateObj = contextEntity(this.hass, this.context);
    if (!stateObj || !isTimer(stateObj.entity_id)) {
      return;
    }

    const wait = nextTurn(
      stateObj,
      usableAdjustments(this._config.adjustments),
      this._drawnAt,
      this.hass.config.version,
      this._takingOff(),
    );
    if (wait === undefined) {
      return;
    }

    // Already past, when drawing took a while: right away.
    const left = wait - (Date.now() - this._drawnAt);
    this._lookAgain = setTimeout(
      () => this.requestUpdate(),
      Math.min(Math.max(left, 0) + AFTER_THE_MOMENT_MS, LONGEST_WAIT_MS),
    );
  }

  /** Seconds pressed to be taken off that the timer's state does not show. */
  private _takingOff(): number {
    const pressed = this._sent
      ? [this._sent.adjustment, ...this._waiting]
      : this._waiting;
    return pressed.reduce(
      (seconds, adjustment) => seconds + Math.max(-adjustment.seconds, 0),
      0,
    );
  }

  /** A press: in line behind the change on its way, if there is one. */
  private _change(adjustment: Adjustment): void {
    this._waiting = [...this._waiting, adjustment];
    if (!this._sent) {
      this._sendNext();
    }
  }

  /**
   * Sends the next change in line, judged by the timer's state and clock of
   * now. A button drawn a moment before its cutoff can be pressed after it,
   * and two quick presses read the same state: taking off more than is left
   * finishes the timer instead of being refused. One that would is dropped,
   * and the buttons are drawn again.
   *
   * A refusal the feature did not see coming, like a timer somebody paused
   * a moment ago, shows in a toast: Home Assistant does that by itself,
   * with its own translated message.
   */
  private _sendNext(): void {
    this._sent = undefined;

    const version = this.hass?.config.version;
    const stateObj =
      this.hass && this.context
        ? contextEntity(this.hass, this.context)
        : undefined;

    let adjustment: Adjustment | undefined;
    const waiting = [...this._waiting];
    while ((adjustment = waiting.shift())) {
      if (stateObj && !refusalOf(stateObj, adjustment, Date.now(), version)) {
        break;
      }
    }
    this._waiting = waiting;
    if (!adjustment) {
      return;
    }

    const sent = { adjustment, from: this._timerState() };
    this._sent = sent;
    this.hass!.callService(
      "timer",
      "change",
      { duration: adjustment.duration },
      { entity_id: this.context!.entity_id },
    ).then(
      () => {
        // Usually in the state by now. If not, the line waits for the state
        // that has it: judging the next one by a state without it is what
        // the line is for. A connection that drops fails the calls, and
        // one that comes back sends the states again.
        if (this._sent === sent && this._timerState() !== sent.from) {
          this._sendNext();
        }
      },
      () => {
        // Shown already, see above. Nothing changed, so the state the next
        // one is judged by is right.
        if (this._sent === sent) {
          this._sendNext();
        }
      },
    );
  }

  static styles = css`
    :host {
      display: block;
    }
    /* The end time gives way to the buttons. When it does not fit next to
       them at their narrowest, it wraps to a second line, which the fixed
       height and the overflow cut off: no time at all beats buttons too
       narrow to read, or a time cut in half. The padding, taken back by
       the margin, leaves room for the focus ring. */
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      align-content: flex-start;
      gap: var(--feature-button-spacing, 12px);
      height: var(--feature-height, 42px);
      padding: 2px;
      margin: -2px;
      overflow: hidden;
      container-type: inline-size;
    }
    .buttons {
      flex: 1 1 0;
      /* Every button gets 36px before the end time gets any: narrow enough
         for three on a phone, wide enough for "+5m". Never more than the
         row, so a tile with many buttons squeezes them, like before,
         instead of cutting the last ones off. */
      min-width: min(
        100%,
        calc(
          var(--buttons) * 36px + (var(--buttons) - 1) *
            var(--feature-button-spacing, 12px)
        )
      );
      display: flex;
      gap: var(--feature-button-spacing, 12px);
      height: 100%;
    }
    /* Secondary, like the line under the name on the tile. On a narrow
       tile only the time is left. */
    .ends-at {
      flex: 0 0 auto;
      white-space: nowrap;
      color: var(--secondary-text-color);
      font-family: var(--ha-font-family-body);
      font-size: var(--ha-font-size-s, 12px);
      font-weight: var(--ha-font-weight-medium, 500);
    }
    @container (max-width: 300px) {
      .ends-at .text {
        display: none;
      }
      .ends-at .narrow {
        display: inline;
      }
    }
    /* Drawn like Home Assistant's own control buttons, from the same
       variables a card hands its features. */
    button {
      flex: 1 1 0;
      min-width: 0;
      position: relative;
      z-index: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0;
      padding: 0;
      border: none;
      border-radius: var(--feature-border-radius, 12px);
      background: none;
      color: var(--primary-text-color);
      font-family: var(--ha-font-family-body);
      font-size: inherit;
      font-weight: var(--ha-font-weight-medium, 500);
      line-height: inherit;
      cursor: pointer;
      overflow: hidden;
      outline: none;
      -webkit-tap-highlight-color: transparent;
      transition: box-shadow 180ms ease-in-out;
      container-type: inline-size;
    }
    button::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      background-color: var(--disabled-color);
      opacity: 0.2;
      transition: opacity 180ms ease-in-out;
    }
    button:hover:not(:disabled)::before {
      opacity: 0.3;
    }
    button:focus-visible {
      box-shadow: 0 0 0 2px var(--feature-color, var(--secondary-text-color));
    }
    button:disabled {
      cursor: not-allowed;
      color: var(--disabled-text-color);
    }
    span {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .narrow {
      display: none;
    }
    /* A tile half a section wide leaves a button too narrow for "+5 min".
       It shortens to "+5m" there. A browser without container queries
       shows the long one, and cuts it off. */
    @container (max-width: 52px) {
      .text {
        display: none;
      }
      .narrow {
        display: inline;
      }
    }
  `;
}

export default defineCardFeature({
  tag: TAG,
  element: SpookTimerAdjustFeature,
  name: "Adjust timer (Spook)",
  configurable: true,
  isSupported: (hass, context) =>
    isTimer(contextEntity(hass, context)?.entity_id),
});
