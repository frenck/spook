/**
 * The devices that dropped off, followed once per page.
 *
 * The card and the badge share one subscription per connection to Home
 * Assistant: the first one starts it, the last one to go ends it. The same
 * shape as the one of the held automations.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isUnavailableDevicesNotLoaded,
  subscribeUnavailableDevices,
  type SpookUnavailableDevices,
} from "@spook/shared/websocket/unavailable-devices-subscribe";

type Connection = HomeAssistant["connection"];

/**
 * How much the devices can be trusted.
 *
 * - `waiting`: not heard yet, Spook is away and asked again soon, or Home
 *   Assistant is still starting. Nothing is shown then: a row that is gone
 *   a moment later is a row that flashed up.
 * - `known`: what Spook says is gone right now.
 * - `refused`: Home Assistant said no, and nobody asks again.
 */
export type DevicesStatus = "waiting" | "known" | "refused";

type Listener = (
  data: SpookUnavailableDevices | undefined,
  status: DevicesStatus,
) => void;

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

/** How long the subscription outlives the last card, for a view being switched. */
export const LINGER = 5_000;

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedSubscription {
  private _data?: SpookUnavailableDevices;

  private _status: DevicesStatus = "waiting";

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
    listener(this._data, this._status);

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

    this._unsubscribe = subscribeUnavailableDevices(this._hass, (event) => {
      if (generation !== this._generation) {
        return;
      }

      if (isUnavailableDevicesNotLoaded(event)) {
        // Spook went, and with it whoever keeps this list true.
        this._drop();
        this._publish(undefined, "waiting");
        this._retryLater();
        return;
      }

      // Home Assistant is starting: nothing is known to be gone yet.
      this._publish(event, event.settled ? "known" : "waiting");
    }).catch((error: unknown) => {
      if (generation === this._generation) {
        this._unsubscribe = undefined;

        if (isNotLoaded(error) || isUnknownCommand(error)) {
          this._publish(undefined, "waiting");
          this._retryLater();
        } else {
          this._publish(undefined, "refused");
          console.error(
            "Spook could not follow the unavailable devices",
            error,
          );
        }
      }

      return undefined;
    });
  }

  private _retryLater(): void {
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = undefined;

      // The last card went while waiting, and this one is on its way out.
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
   * over. What was heard over the old one stays shown until the new one
   * answers: Home Assistant keeps the last known states during an outage
   * too.
   */
  private readonly _reconnected = (): void => {
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._drop();
    this._subscribe();
  };

  private _publish(
    data: SpookUnavailableDevices | undefined,
    status: DevicesStatus,
  ): void {
    this._data = data;
    this._status = status;
    for (const listener of this._listeners) {
      listener(data, status);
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
 * Calls back with the devices Spook says dropped off, and how far that can
 * be trusted, right away and on every change. Returns what stops it.
 */
export const watchUnavailableDevices = (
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
