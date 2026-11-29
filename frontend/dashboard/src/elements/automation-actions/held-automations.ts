/**
 * The automations Spook holds, followed once per page.
 *
 * Every automation tile with the feature wants to know, and a dashboard can
 * have dozens. So they share one subscription per connection to Home
 * Assistant: the first tile starts it, the last one to go ends it.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isHeldAutomationsNotLoaded,
  subscribeHeldAutomations,
  type HeldAutomations,
} from "@spook/shared/websocket/held-automations-subscribe";

type Connection = HomeAssistant["connection"];

/**
 * How much the list can be trusted.
 *
 * - `waiting`: not read yet, or Spook is away and asked again soon. Empty.
 * - `known`: what Spook holds right now.
 * - `refused`: Home Assistant said no, and nobody asks again. Empty.
 */
export type HeldStatus = "waiting" | "known" | "refused";

type Listener = (held: HeldAutomations, status: HeldStatus) => void;

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

/**
 * How long the subscription outlives the last tile. Switching views or
 * editing a dashboard takes every tile away and brings them right back,
 * and that is no reason to unsubscribe and subscribe again.
 */
export const LINGER = 5_000;

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedSubscription {
  private _held: HeldAutomations = {};

  private _status: HeldStatus = "waiting";

  private readonly _listeners = new Set<Listener>();

  private _unsubscribe?: Promise<(() => Promise<void>) | undefined>;

  // Counts up for every subscription, so the answer of an old one that
  // arrives late is recognised and ignored.
  private _generation = 0;

  private _retryTimer?: ReturnType<typeof setTimeout>;

  private _lingerTimer?: ReturnType<typeof setTimeout>;

  public constructor(
    private _hass: HomeAssistant,
    private readonly _forget: () => void,
  ) {
    _hass.connection.addEventListener("ready", this._reconnected);
  }

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._held, this._status);

    if (this._unsubscribe === undefined && this._retryTimer === undefined) {
      this._subscribe();
    }
  }

  public remove(listener: Listener): void {
    if (!this._listeners.delete(listener) || this._listeners.size) {
      return;
    }

    this._lingerTimer = setTimeout(() => this._stop(), LINGER);
  }

  private _subscribe(): void {
    const generation = ++this._generation;

    this._unsubscribe = subscribeHeldAutomations(this._hass, (event) => {
      if (generation !== this._generation) {
        return;
      }

      if (isHeldAutomationsNotLoaded(event)) {
        // Spook went, and with it whoever puts these automations back. A
        // tile saying "back at" would be a promise nobody keeps.
        this._drop();
        this._publish({}, "waiting");
        this._retryLater();
        return;
      }

      this._publish(event.held, "known");
    }).catch((error: unknown) => {
      if (generation === this._generation) {
        this._unsubscribe = undefined;

        // Whatever was heard before, like over the connection before a
        // reconnect, nobody keeps up to date any more. A tile saying "back
        // at" from that would hide its durations for good.
        if (isNotLoaded(error) || isUnknownCommand(error)) {
          this._publish({}, "waiting");
          this._retryLater();
        } else {
          this._publish({}, "refused");

          // Like a Home Assistant that refuses. The buttons work without
          // the times, so the tiles carry on without them.
          console.error("Spook could not follow its held automations", error);
        }
      }

      return undefined;
    });
  }

  private _retryLater(): void {
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = undefined;

      // The last tile went while waiting, and this one is on its way out.
      if (this._listeners.size) {
        this._subscribe();
      }
    }, RETRY_AFTER);
  }

  /** Let go of the subscription there is, if any. */
  private _drop(): void {
    this._generation++;
    const unsubscribe = this._unsubscribe;
    this._unsubscribe = undefined;

    // One Spook ended itself, or one lost with the connection, cannot be
    // ended twice. Home Assistant says so, and that is fine.
    unsubscribe
      ?.then((unsub) => unsub?.())
      .catch(() => {
        // Nothing left to end.
      });
  }

  /**
   * The connection is back, after Home Assistant restarted or the network
   * dropped. The subscription went with the old connection, so it starts
   * over, and the first event brings the whole list again.
   */
  private readonly _reconnected = (): void => {
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._drop();
    this._subscribe();
  };

  private _publish(held: HeldAutomations, status: HeldStatus): void {
    this._held = held;
    this._status = status;
    for (const listener of this._listeners) {
      listener(held, status);
    }
  }

  private _stop(): void {
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._lingerTimer = undefined;
    this._drop();
    this._hass.connection.removeEventListener("ready", this._reconnected);
    this._forget();
  }
}

const shared = new WeakMap<Connection, SharedSubscription>();

/**
 * Calls back with the automations Spook holds, and how far that can be
 * trusted, right away and on every change. Returns what stops it.
 */
export const watchHeldAutomations = (
  hass: HomeAssistant,
  listener: Listener,
): (() => void) => {
  const { connection } = hass;
  let subscription = shared.get(connection);

  if (!subscription) {
    subscription = new SharedSubscription(hass, () =>
      shared.delete(connection),
    );
    shared.set(connection, subscription);
  }

  subscription.add(hass, listener);

  const watching = subscription;
  return () => watching.remove(listener);
};
