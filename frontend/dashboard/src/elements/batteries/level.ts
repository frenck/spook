/**
 * The level a battery counts as low at, as Spook has it set, followed once
 * per page.
 *
 * Set on the Settings page of Spook's panel, and read by Spook's happiness
 * too, so the card and Spook agree on what is low. A card with its own
 * `threshold` goes by that instead.
 *
 * Followed with `spook/settings/subscribe`. Asked again when Spook comes
 * back after a reload, and after a reconnect. Every card and badge on the
 * page shares the one subscription.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isSettingsNotLoaded,
  subscribeSpookSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { DEFAULT_THRESHOLD } from "./batteries";
import { LINGER, RETRY_AFTER, type LabelStatus } from "./label";

type Connection = HomeAssistant["connection"];

type Listener = (level: number, status: LabelStatus) => void;

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedLevel {
  private _level = DEFAULT_THRESHOLD;

  private _status: LabelStatus = "waiting";

  private readonly _listeners = new Set<Listener>();

  // Counts up for every subscription, so an event or an answer of an old
  // one that arrives late is ignored.
  private _generation = 0;

  private _retryTimer?: ReturnType<typeof setTimeout>;

  private _lingerTimer?: ReturnType<typeof setTimeout>;

  private _unsubscribe?: Promise<(() => Promise<void>) | undefined>;

  public constructor(
    private _hass: HomeAssistant,
    private readonly _forget: () => void,
  ) {
    // The connection subscribes again by itself after a reconnect, but a
    // Spook that is not ready yet refuses, and that refusal reaches nobody.
    // So it starts over, like the label does.
    _hass.connection.addEventListener("ready", this._subscribe);
    this._subscribe();
  }

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._level, this._status);
  }

  public remove(listener: Listener): void {
    if (!this._listeners.delete(listener) || this._listeners.size) {
      return;
    }

    this._lingerTimer = setTimeout(() => this._stop(), LINGER);
  }

  private readonly _subscribe = (): void => {
    this._drop();
    const generation = ++this._generation;
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;

    this._unsubscribe = subscribeSpookSettings(this._hass, (event) => {
      if (generation !== this._generation) {
        return;
      }

      // Spook went, and the subscription with it. What was known stays
      // known until it is back: a reload does not change the level.
      if (isSettingsNotLoaded(event)) {
        this._drop();
        this._retryTimer = setTimeout(this._subscribe, RETRY_AFTER);
        return;
      }

      this._publish(event.settings.low_battery_level, "known");
    }).catch((error: unknown) => {
      if (generation !== this._generation) {
        return undefined;
      }

      // Spook reloads, or has not started yet.
      if (isNotLoaded(error) || isUnknownCommand(error)) {
        this._retryTimer = setTimeout(this._subscribe, RETRY_AFTER);
        return undefined;
      }

      // Asking does not work at all. Shown with Home Assistant's own 20,
      // then: a card that says something beats an empty one hidden.
      console.error("Spook could not tell its low battery level", error);
      this._publish(DEFAULT_THRESHOLD, "known");
      return undefined;
    });
  };

  /** Let go of the subscription there is, if any. */
  private _drop(): void {
    this._generation++;
    const ending = this._unsubscribe;
    this._unsubscribe = undefined;

    // One Spook ended itself, or one lost with the connection, cannot be
    // ended twice. Home Assistant says so, and that is fine.
    ending
      ?.then((unsubscribe) => unsubscribe?.())
      .catch(() => {
        // Nothing left to end.
      });
  }

  private _publish(level: number, status: LabelStatus): void {
    if (level === this._level && status === this._status) {
      return;
    }

    this._level = level;
    this._status = status;
    for (const listener of this._listeners) {
      listener(level, status);
    }
  }

  private _stop(): void {
    this._hass.connection.removeEventListener("ready", this._subscribe);
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._lingerTimer = undefined;
    this._drop();
    this._forget();
  }
}

const shared = new WeakMap<Connection, SharedLevel>();

/**
 * Calls back with the level a battery counts as low at, right away and
 * whenever it changes. Returns what stops it.
 */
export const watchSpookLowBatteryLevel = (
  hass: HomeAssistant,
  listener: Listener,
): (() => void) => {
  const { connection } = hass;
  let level = shared.get(connection);

  if (!level) {
    level = new SharedLevel(hass, () => shared.delete(connection));
    shared.set(connection, level);
  }

  level.add(hass, listener);

  const watching = level;
  return () => watching.remove(listener);
};
