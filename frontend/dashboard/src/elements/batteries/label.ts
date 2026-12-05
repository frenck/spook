/**
 * Which label is Spook's, followed once per page.
 *
 * Asked of Spook, which goes by the label's ID: the name is the user's to
 * change. Asked again when a label comes or goes, and after a reconnect.
 * Every card and badge on the page shares the one answer.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotLoaded } from "@spook/shared/websocket/command";
import { fetchSpookExclusionLabel } from "@spook/shared/websocket/exclusions-label";

type Connection = HomeAssistant["connection"];

/**
 * - `waiting`: not known yet. A card shows nothing rather than rows that
 *   might be left out a moment later.
 * - `known`: the label's ID, or null while there is none.
 */
export type LabelStatus = "waiting" | "known";

type Listener = (labelId: string | null, status: LabelStatus) => void;

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

/** How long the watch outlives the last card, for a view being switched. */
export const LINGER = 5_000;

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedLabel {
  private _labelId: string | null = null;

  private _status: LabelStatus = "waiting";

  private readonly _listeners = new Set<Listener>();

  // Counts up for every ask, so an answer that arrives late is ignored.
  private _generation = 0;

  private _retryTimer?: ReturnType<typeof setTimeout>;

  private _lingerTimer?: ReturnType<typeof setTimeout>;

  private _unsubscribe?: Promise<(() => Promise<void>) | undefined>;

  public constructor(
    private _hass: HomeAssistant,
    private readonly _forget: () => void,
  ) {
    _hass.connection.addEventListener("ready", this._ask);

    // Spook's label made, or removed. Home Assistant lets every user follow
    // the label registry, the frontend does too.
    this._unsubscribe = _hass.connection
      .subscribeEvents(this._ask, "label_registry_updated")
      .catch((error: unknown) => {
        console.error("Spook could not follow the labels", error);
        return undefined;
      });

    this._ask();
  }

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._labelId, this._status);
  }

  public remove(listener: Listener): void {
    if (!this._listeners.delete(listener) || this._listeners.size) {
      return;
    }

    this._lingerTimer = setTimeout(() => this._stop(), LINGER);
  }

  private readonly _ask = (): void => {
    const generation = ++this._generation;
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;

    fetchSpookExclusionLabel(this._hass).then(
      ({ label_id }) => {
        if (generation === this._generation) {
          this._publish(label_id, "known");
        }
      },
      (error: unknown) => {
        if (generation !== this._generation) {
          return;
        }

        // Spook reloads, or has not started yet. What was known stays
        // known: the label does not change with a reload.
        if (isNotLoaded(error) || isUnknownCommand(error)) {
          this._retryTimer = setTimeout(this._ask, RETRY_AFTER);
          return;
        }

        // Asking does not work at all. Shown without the label, then: a
        // battery too many on the card beats an empty one hidden.
        console.error("Spook could not tell which label is its own", error);
        this._publish(null, "known");
      },
    );
  };

  private _publish(labelId: string | null, status: LabelStatus): void {
    if (labelId === this._labelId && status === this._status) {
      return;
    }

    this._labelId = labelId;
    this._status = status;
    for (const listener of this._listeners) {
      listener(labelId, status);
    }
  }

  private _stop(): void {
    this._generation++;
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._lingerTimer = undefined;
    this._hass.connection.removeEventListener("ready", this._ask);
    this._unsubscribe
      ?.then((unsubscribe) => unsubscribe?.())
      .catch(() => {
        // Gone with the connection already.
      });
    this._forget();
  }
}

const shared = new WeakMap<Connection, SharedLabel>();

/**
 * Calls back with the ID of Spook's label, right away and whenever it
 * changes. Returns what stops it.
 */
export const watchSpookLabel = (
  hass: HomeAssistant,
  listener: Listener,
): (() => void) => {
  const { connection } = hass;
  let label = shared.get(connection);

  if (!label) {
    label = new SharedLabel(hass, () => shared.delete(connection));
    shared.set(connection, label);
  }

  label.add(hass, listener);

  const watching = label;
  return () => watching.remove(listener);
};
