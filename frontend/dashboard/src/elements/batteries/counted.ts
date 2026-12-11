/**
 * The batteries that count, as Spook has them, followed once per page.
 *
 * Spook decides which battery entities count: not hidden, not of a phone,
 * and not left out by Spook's list or label. The list itself stays with
 * Spook, which sends only what is left once it is applied. Which of those
 * is low, and which charges, a card works out from the states.
 *
 * Followed with `spook/batteries/subscribe`. Asked again when Spook comes
 * back after a reload, and after a reconnect. Every card and badge on the
 * page shares the one subscription.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import {
  isBatteriesNotLoaded,
  subscribeSpookBatteries,
} from "@spook/shared/websocket/batteries-subscribe";
import { isNotLoaded } from "@spook/shared/websocket/command";

type Connection = HomeAssistant["connection"];

/** The entity IDs of the batteries that count. */
export type CountedBatteries = ReadonlySet<string>;

/**
 * - `waiting`: not known yet. A card shows nothing rather than rows that
 *   might be left out a moment later.
 * - `known`: what Spook said.
 */
export type WatchStatus = "waiting" | "known";

type Listener = (counted: CountedBatteries, status: WatchStatus) => void;

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

/** How long the watch outlives the last card, for a view being switched. */
export const LINGER = 5_000;

const NONE_YET: CountedBatteries = new Set();

const sameSet = (first: CountedBatteries, second: CountedBatteries): boolean =>
  first.size === second.size && [...first].every((key) => second.has(key));

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedBatteries {
  private _counted = NONE_YET;

  private _status: WatchStatus = "waiting";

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
    // The subscription went with the old connection, and a Spook that is
    // not ready yet refuses a new one. So it starts over by itself.
    _hass.connection.addEventListener("ready", this._subscribe);
    this._subscribe();
  }

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._counted, this._status);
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

    this._unsubscribe = subscribeSpookBatteries(this._hass, (event) => {
      if (generation !== this._generation) {
        return;
      }

      // Spook went, and the subscription with it. What was known stays
      // known until it is back: a reload does not change what counts.
      if (isBatteriesNotLoaded(event)) {
        this._drop();
        this._retryTimer = setTimeout(this._subscribe, RETRY_AFTER);
        return;
      }

      this._publish(new Set(event.batteries), "known");
    }).catch((error: unknown) => {
      if (generation !== this._generation) {
        return undefined;
      }

      // Spook reloads, or has not started yet.
      if (isNotLoaded(error) || isUnknownCommand(error)) {
        this._retryTimer = setTimeout(this._subscribe, RETRY_AFTER);
        return undefined;
      }

      // Asking does not work at all. Without Spook's word, no battery is
      // known to count: shown is none rather than one that is skipped.
      // That holds as much for what an earlier subscription told.
      console.error("Spook could not tell which batteries count", error);
      this._publish(NONE_YET, "waiting");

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

  private _publish(counted: CountedBatteries, status: WatchStatus): void {
    if (status === this._status && sameSet(counted, this._counted)) {
      return;
    }

    // A new set only when it changed: a card compares it by identity.
    this._counted = counted;
    this._status = status;
    for (const listener of this._listeners) {
      listener(counted, status);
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

const shared = new WeakMap<Connection, SharedBatteries>();

/**
 * Calls back with the batteries that count, right away and whenever that
 * changes. Returns what stops it.
 */
export const watchSpookBatteries = (
  hass: HomeAssistant,
  listener: Listener,
): (() => void) => {
  const { connection } = hass;
  let batteries = shared.get(connection);

  if (!batteries) {
    batteries = new SharedBatteries(hass, () => shared.delete(connection));
    shared.set(connection, batteries);
  }

  batteries.add(hass, listener);

  const watching = batteries;
  return () => watching.remove(listener);
};
