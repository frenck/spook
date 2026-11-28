/**
 * The parts of Home Assistant's `hass` object that Spook reads.
 *
 * Written by hand, and only what Spook uses. Home Assistant publishes no
 * types for it, and a copy of the frontend's would go stale without anybody
 * noticing. Add a field here when a frontend of Spook starts reading it.
 */

/** Values filled into the placeholders of a translated string. */
export type LocalizeValues = Record<string, string | number | null | undefined>;

/** Looks up a translated string by its key. An unknown key gives "". */
export type LocalizeFunc = (key: string, values?: LocalizeValues) => string;

/** One entity, as `hass.states` holds it. */
export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export interface HomeAssistant {
  /** The language the frontend shows, like `en` or `pt-BR`. */
  language: string;

  /** Every entity, by its ID. */
  states: Record<string, HassEntity>;

  /** Who is looking. */
  user?: {
    id: string;
    name: string;
    is_admin: boolean;
  };

  /** Whether the frontend is dark right now. */
  themes: {
    darkMode: boolean;
  };

  /** The websocket connection the frontend holds to Home Assistant. */
  connection: {
    /**
     * Calls back on every event of this type. Resolves with what stops it,
     * once Home Assistant confirmed the subscription.
     */
    subscribeEvents(
      callback: (event: unknown) => void,
      eventType: string,
    ): Promise<() => Promise<void>>;

    /**
     * Sends a command that starts a subscription, and calls back on every
     * event it sends. Resolves with what stops it, once Home Assistant
     * answered the command. Subscribes again by itself after a reconnect.
     */
    subscribeMessage<Message>(
      callback: (message: Message) => void,
      subscribeMessage: { type: string; [key: string]: unknown },
    ): Promise<() => Promise<void>>;
  };

  /** Sends a websocket command, and resolves with its result. */
  callWS<Result>(message: {
    type: string;
    [key: string]: unknown;
  }): Promise<Result>;

  /**
   * Performs an action. A failed one shows its error in a toast by itself,
   * translated, unless `notifyOnError` is false.
   */
  callService(
    domain: string,
    service: string,
    serviceData?: Record<string, unknown>,
    target?: { entity_id?: string | string[] },
    notifyOnError?: boolean,
  ): Promise<unknown>;

  localize: LocalizeFunc;

  /**
   * Loads one category of the backend's translations into `localize`. Cheap
   * after the first call: the frontend keeps what it loaded.
   */
  loadBackendTranslation(
    category: string,
    integration?: string | string[],
    configFlow?: boolean,
  ): Promise<LocalizeFunc>;
}
