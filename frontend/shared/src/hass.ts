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

/** An entity, as the entity registry hands it to the frontend. */
export interface HassEntityRegistryEntry {
  entity_id: string;
  device_id?: string;
  area_id?: string;
  hidden?: boolean;
  entity_category?: "config" | "diagnostic";
  /** The integration that provides it, like `mobile_app`. */
  platform?: string;
  /**
   * The key the integration translates its name by. The integration picks
   * it, so it stays what it is when somebody renames the entity.
   */
  translation_key?: string;
  /** The IDs of the labels it carries itself. */
  labels?: string[];
  /** Its name, for one without a state to read `friendly_name` from. */
  name?: string | null;
}

/** A device, as much of the device registry as Spook reads. */
export interface HassDeviceRegistryEntry {
  id: string;
  manufacturer?: string | null;
  model?: string | null;
  area_id?: string | null;
  /** A device that is part of another, and sits where that one sits. */
  parent_device_id?: string | null;
  /** The name the integration gave it. */
  name?: string | null;
  /** The name somebody gave it, which wins. */
  name_by_user?: string | null;
  /** The IDs of the labels it carries itself. */
  labels?: string[];
}

/** An area, as much of the area registry as Spook reads. */
export interface HassAreaRegistryEntry {
  area_id: string;
  name: string;
  /** The floor it is on, if somebody put it on one. */
  floor_id?: string | null;
  icon?: string | null;
  /** The IDs of the labels it carries itself. */
  labels?: string[];
}

/** A floor, as much of the floor registry as Spook reads. */
export interface HassFloorRegistryEntry {
  floor_id: string;
  name: string;
  icon?: string | null;
}

/**
 * One panel of Home Assistant, as `hass.panels` holds it: a page with an
 * item in the sidebar, unless it is hidden. What an administrator changed
 * with `frontend/update_panel` is in already.
 */
export interface HassPanel {
  /** The page it loads, like `lovelace`, `history` or `custom`. */
  component_name: string;
  /** Like `mdi:chart-box`, or null for one that has none. */
  icon: string | null;
  /**
   * The sidebar's name for it. Home Assistant's own are keys it translates,
   * like `history`. Null for one that has no item.
   */
  title: string | null;
  /** Without the leading slash, like `history` or `dashboard-home`. */
  url_path: string;
  require_admin: boolean;
  show_in_sidebar: boolean;
  /** The legacy Overview dashboard has one; Home Assistant's own do not. */
  config?: unknown;
}

/**
 * One installed theme: CSS custom properties without their `--`, like
 * `primary-color`. One with `modes` has a light and a dark look, or one of
 * the two. Written by a person in YAML, so anything can be in it.
 */
export type ThemeDefinition = Record<string, unknown> & {
  modes?: { light?: Record<string, unknown>; dark?: Record<string, unknown> };
};

/**
 * One field of an action, as `hass.services` holds it. A section of fields,
 * like the advanced ones of `light.turn_on`, has `fields` of its own and is
 * no field itself.
 */
export interface HassServiceField {
  name?: string;
  description?: string;
  required?: boolean;
  advanced?: boolean;
  example?: unknown;
  /** Like `{ select: { options: [...] } }` or `{ boolean: {} }`. */
  selector?: Record<string, unknown> | null;
  fields?: Record<string, HassServiceField>;
  collapsed?: boolean;
}

/** One action, as `hass.services` holds it. */
export interface HassService {
  name?: string;
  description?: string;
  fields: Record<string, HassServiceField>;
  /** Filled into the placeholders of its translated name and description. */
  description_placeholders?: Record<string, string>;
}

export interface HomeAssistant {
  /** The language the frontend shows, like `en` or `pt-BR`. */
  language: string;

  /** What the frontend knows about each language. Only the parts Spook reads. */
  translationMetadata?: {
    translations: Record<string, { isRTL?: boolean }>;
  };

  /**
   * Every action who is looking can see, by domain and then by name: what
   * the frontend has from `get_services`.
   */
  services?: Record<string, Record<string, HassService>>;

  /** Every entity, by its ID. */
  states: Record<string, HassEntity>;

  /** The entity registry, by entity ID. Entities without a unique ID are not in it. */
  entities: Record<string, HassEntityRegistryEntry>;

  /** The device registry, by device ID. */
  devices: Record<string, HassDeviceRegistryEntry>;

  /** The area registry, by area ID, in the order somebody sorted them. */
  areas: Record<string, HassAreaRegistryEntry>;

  /** The floor registry, by floor ID, in the order somebody sorted them. */
  floors: Record<string, HassFloorRegistryEntry>;

  /** Every panel who is looking may open, by its URL path. */
  panels: Record<string, HassPanel>;

  /**
   * How the person looking wants things shown, from their profile. Only the
   * parts Spook reads.
   */
  locale: {
    language: string;
    /** `language` and `system` follow those; `12` and `24` are a choice. */
    time_format: "language" | "system" | "12" | "24";
    /** The browser's time zone, or the one of Home Assistant itself. */
    time_zone: "local" | "server";
  };

  /** How Home Assistant itself is set up. */
  config: {
    /** The time zone of Home Assistant, like `Europe/Amsterdam`. */
    time_zone: string;
    /** The version of Home Assistant, like `2026.11.3` or `2026.12.0b2`. */
    version?: string;
  };

  /** Who is looking. */
  user?: {
    id: string;
    name: string;
    is_admin: boolean;
  };

  /** Whether the frontend is dark right now, and the themes it has. */
  themes: {
    darkMode: boolean;
    /** The name of the theme the frontend shows now, `default` for its own. */
    theme?: string;
    /** Every installed theme, by name: what `frontend/get_themes` sends. */
    themes?: Record<string, ThemeDefinition>;
  };

  /** What somebody picked for the sidebar: open, hidden, or only its icons. */
  dockedSidebar?: "docked" | "always_hidden" | "auto";

  /** Whether the frontend leaves out its sidebar and menu button. */
  kioskMode?: boolean;

  /** The login. In one of the apps, it has what that app can do itself. */
  auth?: {
    external?: {
      config: {
        /** The app draws the sidebar, so the frontend does not. */
        hasSidebar?: boolean;
      };
    };
  };

  /** The websocket connection the frontend holds to Home Assistant. */
  connection: {
    /** Sends a command, and resolves with what Home Assistant answers. */
    sendMessagePromise<Result>(message: {
      type: string;
      [key: string]: unknown;
    }): Promise<Result>;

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
     * answered the command. Subscribes again by itself after a reconnect,
     * unless `resubscribe` is off.
     */
    subscribeMessage<Message>(
      callback: (message: Message) => void,
      subscribeMessage: { type: string; [key: string]: unknown },
      options?: { resubscribe?: boolean },
    ): Promise<() => Promise<void>>;

    /**
     * Whether the socket is up now. While it is not, a command waits for
     * it, and is sent once it is back.
     */
    connected?: boolean;

    /** Calls back when the connection is (back) up, or lost. */
    addEventListener(
      eventType: "ready" | "disconnected",
      callback: () => void,
    ): void;

    removeEventListener(
      eventType: "ready" | "disconnected",
      callback: () => void,
    ): void;
  };

  /**
   * Calls Home Assistant's REST API, with the login of who is looking, like
   * `callApi("POST", "config/config_entries/entry/<id>/reload")`.
   */
  callApi<Result>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    parameters?: Record<string, unknown>,
  ): Promise<Result>;

  /**
   * Fetches a path of Home Assistant with the login of who is looking, like
   * `fetchWithAuth("/api/image/upload", { method: "POST", body })`. For what
   * `callApi` cannot send, like a file.
   */
  fetchWithAuth(path: string, init?: RequestInit): Promise<Response>;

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
   * The name of an entity, the way Home Assistant shows it. Takes what a
   * card's `name` option holds: a name, or what the name picker makes.
   */
  formatEntityName(stateObj: HassEntity, name?: unknown): string;

  /**
   * The state of an entity, the way Home Assistant shows it: translated,
   * with its unit, in the number format of who is looking.
   */
  formatEntityState(stateObj: HassEntity, state?: string): string;

  /**
   * Loads one category of the backend's translations into `localize`. Cheap
   * after the first call: the frontend keeps what it loaded.
   */
  loadBackendTranslation(
    category: string,
    integration?: string | string[],
    configFlow?: boolean,
  ): Promise<LocalizeFunc>;

  /**
   * Loads the frontend's own translations of one of its panels, like
   * `config` for Settings. Cheap after the first call too.
   */
  loadFragmentTranslation(fragment: string): Promise<LocalizeFunc | undefined>;
}
