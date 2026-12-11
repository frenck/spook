/**
 * The level a battery counts as low at, as Spook has it set, followed once
 * per page. With the home batteries of the energy dashboard, which are
 * never low.
 *
 * Set on the Settings page of Spook's panel, and read by Spook's happiness
 * too, so the card and Spook agree on what is low. A card with its own
 * `threshold` goes by that instead. A home battery is never low, threshold
 * or not: Spook says which those are, so the card does not work it out
 * again.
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
  type SpookHomeBatteries,
} from "@spook/shared/websocket/settings-subscribe";
import { DEFAULT_THRESHOLD, type HomeBatteries } from "./batteries";
import { LINGER, RETRY_AFTER, type WatchStatus } from "./counted";

type Connection = HomeAssistant["connection"];

type Listener = (
  level: number,
  status: WatchStatus,
  homeBatteries: HomeBatteries,
) => void;

const NO_HOME_BATTERIES: HomeBatteries = new Set();

const homeBatteriesOf = (
  homeBatteries: SpookHomeBatteries | undefined,
): HomeBatteries =>
  homeBatteries
    ? new Set([...homeBatteries.devices, ...homeBatteries.entities])
    : NO_HOME_BATTERIES;

const sameSet = (first: HomeBatteries, second: HomeBatteries): boolean =>
  first.size === second.size && [...first].every((key) => second.has(key));

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedLevel {
  private _level = DEFAULT_THRESHOLD;

  private _status: WatchStatus = "waiting";

  private _homeBatteries = NO_HOME_BATTERIES;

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
    // So it starts over, like the batteries that count do.
    _hass.connection.addEventListener("ready", this._subscribe);
    this._subscribe();
  }

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._level, this._status, this._homeBatteries);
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

      this._publish(
        event.settings.low_battery_level,
        "known",
        homeBatteriesOf(event.home_batteries),
      );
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
      this._publish(DEFAULT_THRESHOLD, "known", NO_HOME_BATTERIES);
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

  private _publish(
    level: number,
    status: WatchStatus,
    homeBatteries: HomeBatteries,
  ): void {
    if (
      level === this._level &&
      status === this._status &&
      sameSet(homeBatteries, this._homeBatteries)
    ) {
      return;
    }

    this._level = level;
    this._status = status;
    this._homeBatteries = homeBatteries;
    for (const listener of this._listeners) {
      listener(level, status, homeBatteries);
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
 * Calls back with the level a battery counts as low at, and the home
 * batteries, right away and whenever either changes. Returns what stops it.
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
