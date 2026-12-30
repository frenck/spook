/**
 * `spook/settings/subscribe`: follows Spook's own settings. Open to
 * everybody: a card on a dashboard reads them for whoever looks at it.
 *
 * Every event holds every setting, and the home batteries of the energy
 * dashboard. When Spook unloads, a last event says so, and the
 * subscription ends: subscribe again once it is back.
 */
import type { HomeAssistant } from "../hass";

/** Spook's own settings that are a whole number. */
export interface SpookNumberSettings {
  /** A battery at or below this percentage is low. 20 unless set. */
  low_battery_level: number;
  /** Days a custom integration nothing uses is left alone. 7 unless set. */
  unused_custom_integrations_grace_days: number;
  /**
   * Days a new area, floor or label, or a blueprint added or edited, is left
   * alone by the tidiness repairs. 1 unless set.
   */
  tidiness_grace_days: number;
  /**
   * Hours a low battery, an offline Zigbee or Z-Wave device, a waiting
   * restart or reboot, or an integration that keeps retrying is left alone
   * before it costs Spook's happiness. 24 unless set.
   */
  happiness_counts_after_hours: number;
  /**
   * Minutes an integration that failed to set up, or keeps retrying, is left
   * alone before it shows on the failed integrations card. A failed one costs
   * Spook's happiness after these too. 15 unless set.
   */
  failed_integrations_after_minutes: number;
  /**
   * Days the automatic backup can be later than its schedule before it is
   * overdue and costs Spook's happiness. 1 unless set.
   */
  backup_late_days: number;
}

/** Spook's own settings that are a switch. */
export interface SpookSwitchSettings {
  /**
   * Whether Spook listens, on the network, over Bluetooth and to infrared
   * receivers, for devices that need an integration that is not set up.
   * On unless switched off.
   */
  discovery: boolean;
  /**
   * Whether Spook's panel has an item in Home Assistant's sidebar, for every
   * administrator. On unless switched off.
   */
  panel_in_sidebar: boolean;
  /**
   * Whether X-ray has an item of its own in Home Assistant's sidebar, for
   * every administrator. On unless switched off.
   */
  xray_in_sidebar: boolean;
}

/** Spook's own settings that are text. */
export interface SpookTextSettings {
  /**
   * What a browser tab says in place of "Home Assistant", and the name of
   * Home Assistant installed as an app. `null` unless set.
   */
  browser_tab_title: string | null;
  /**
   * The image a browser tab shows, and the icon of Home Assistant installed
   * as an app: the ID of an image uploaded in Spook's panel, through Home
   * Assistant's image upload. `null` unless set.
   */
  browser_tab_icon: string | null;
}

/** Where VS Code may connect to this home from, with Spook's extension. */
export type SpookVSCodeAccess =
  "anywhere" | "home_network_tailscale" | "home_network" | "nowhere";

/** Spook's own settings that are one of a few choices. */
export interface SpookChoiceSettings {
  /**
   * Where VS Code may connect from: anywhere, the home's own network with or
   * without Tailscale, or nowhere. Studio Code Server connects from the
   * home's own network. `home_network` unless set.
   */
  vscode_access: SpookVSCodeAccess;
}

/** Spook's own settings. */
export interface SpookSettings
  extends
    SpookNumberSettings,
    SpookSwitchSettings,
    SpookTextSettings,
    SpookChoiceSettings {}

/** Spook's own settings that are text. */
export type SpookTextSetting = keyof SpookTextSettings;

/**
 * The home batteries: the ones of the energy dashboard, and the devices that
 * measure battery power or stored energy. Run down on purpose, so never
 * low, whatever the level a battery is low at.
 */
export interface SpookHomeBatteries {
  /** The devices that are a home battery. */
  devices: string[];
  /** What the energy dashboard names, for a battery without a device. */
  entities: string[];
}

/** An event with every setting. */
export interface SpookSettingsEvent {
  settings: SpookSettings;
  /** Missing from a Spook from before it sent them. */
  home_batteries?: SpookHomeBatteries;
}

/** The last event, when Spook unloads. */
export interface SpookSettingsNotLoaded {
  not_loaded: true;
}

/** Whether this is the event that says Spook unloaded. */
export const isSettingsNotLoaded = (
  event: SpookSettingsEvent | SpookSettingsNotLoaded,
): event is SpookSettingsNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 */
export const subscribeSpookSettings = (
  hass: HomeAssistant,
  callback: (event: SpookSettingsEvent | SpookSettingsNotLoaded) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookSettingsEvent | SpookSettingsNotLoaded>(
    callback,
    { type: "spook/settings/subscribe" },
  );
