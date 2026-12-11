/**
 * A Home Assistant with batteries in it, for the batteries card and badge:
 * devices and areas in the registries, and Spook telling which batteries
 * count and where a battery is low.
 */
import { vi } from "vitest";
import type {
  HassAreaRegistryEntry,
  HassDeviceRegistryEntry,
  HassEntity,
  HassEntityRegistryEntry,
  HomeAssistant,
} from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";

// Well before any test's "now", so nothing reads as just changed.
const LONG_AGO = "2026-11-01T08:00:00+00:00";

export const entity = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
  lastChanged = LONG_AGO,
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes,
  last_changed: lastChanged,
  last_updated: lastChanged,
});

/** A battery level sensor. */
export const level = (
  entityId: string,
  state: string,
  lastChanged?: string,
): HassEntity =>
  entity(entityId, state, { device_class: "battery" }, lastChanged);

/** A low battery binary sensor: on is low. */
export const lowSensor = (entityId: string, state: string): HassEntity =>
  entity(entityId, state, { device_class: "battery" });

/** Whether the device charges. */
export const charging = (entityId: string, state: string): HassEntity =>
  entity(entityId, state, { device_class: "battery_charging" });

export interface Home {
  states?: HassEntity[];
  entities?: HassEntityRegistryEntry[];
  devices?: HassDeviceRegistryEntry[];
  areas?: HassAreaRegistryEntry[];
  /**
   * What `spook/batteries/subscribe` sends first, or fails with. Every
   * battery in `states` by default, like Spook with nothing skipped. `later`
   * sends nothing until `setBatteries`.
   */
  batteries?: string[] | "later" | { fail: unknown };
  /** What `spook/settings/subscribe` sends first, or fails with. */
  lowBatteryLevel?: number | { fail: unknown };
  /** The home batteries of the energy dashboard that Spook sends along. */
  homeBatteries?: HomeBatteriesSent;
}

/** The home batteries, the way `spook/settings/subscribe` sends them. */
export interface HomeBatteriesSent {
  devices: string[];
  entities: string[];
}

/** The batteries among these states, the way Spook counts them by default. */
export const batteriesIn = (states: HassEntity[]): string[] =>
  states
    .filter(
      (item) =>
        item.attributes.device_class === "battery" &&
        /^(sensor|binary_sensor)\./.test(item.entity_id),
    )
    .map((item) => item.entity_id);

export const batteriesHass = ({
  states = [],
  entities = [],
  devices = [],
  areas = [],
  batteries = batteriesIn(states),
  lowBatteryLevel = 20,
  homeBatteries = { devices: [], entities: [] },
}: Home = {}) => {
  let batteriesEvent: ((event: unknown) => void) | undefined;
  let settingsEvent: ((event: unknown) => void) | undefined;

  const subscribeBatteries = async (callback: (event: unknown) => void) => {
    if (typeof batteries === "object" && !Array.isArray(batteries)) {
      throw batteries.fail;
    }
    batteriesEvent = callback;
    if (batteries !== "later") {
      callback({ batteries });
    }
    return async () => {
      if (batteriesEvent === callback) {
        batteriesEvent = undefined;
      }
    };
  };

  const hass: HomeAssistant = fakeHass({
    user: { id: "abc", name: "Someone", is_admin: false },
    states: Object.fromEntries(states.map((item) => [item.entity_id, item])),
    entities: Object.fromEntries(
      entities.map((item) => [item.entity_id, item]),
    ),
    devices: Object.fromEntries(devices.map((item) => [item.id, item])),
    areas: Object.fromEntries(areas.map((item) => [item.area_id, item])),
    connection: {
      ...fakeHass().connection,
      subscribeMessage: vi.fn(
        async (
          callback: (event: unknown) => void,
          message: { type: string },
        ) => {
          if (message.type === "spook/batteries/subscribe") {
            return subscribeBatteries(callback);
          }
          if (message.type !== "spook/settings/subscribe") {
            throw new Error(`unexpected ${message.type}`);
          }
          if (typeof lowBatteryLevel === "object") {
            throw lowBatteryLevel.fail;
          }
          settingsEvent = callback;
          callback({
            settings: { low_battery_level: lowBatteryLevel },
            home_batteries: homeBatteries,
          });
          return async () => {
            if (settingsEvent === callback) {
              settingsEvent = undefined;
            }
          };
        },
      ) as unknown as HomeAssistant["connection"]["subscribeMessage"],
    },
    localize: vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`,
    ),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });

  return {
    hass,
    /** Spook says other batteries count now, like after a skip. */
    setBatteries: (next: string[]) => {
      batteries = next;
      batteriesEvent?.({ batteries: next });
    },
    /** Spook unloads: the last event of the batteries subscription. */
    batteriesUnloaded: () => {
      const callback = batteriesEvent;
      batteriesEvent = undefined;
      callback?.({ not_loaded: true });
    },
    /** Whether anything follows the batteries that count right now. */
    followsBatteries: () => batteriesEvent !== undefined,
    /** Somebody set another low battery level in Spook's panel. */
    setLowBatteryLevel: (next: number) => {
      lowBatteryLevel = next;
      settingsEvent?.({
        settings: { low_battery_level: next },
        home_batteries: homeBatteries,
      });
    },
    /** Somebody changed the batteries of the energy dashboard. */
    setHomeBatteries: (next: HomeBatteriesSent) => {
      homeBatteries = next;
      settingsEvent?.({
        settings: { low_battery_level: lowBatteryLevel },
        home_batteries: next,
      });
    },
    /** Spook unloads: the last event of the settings subscription. */
    settingsUnloaded: () => {
      const callback = settingsEvent;
      settingsEvent = undefined;
      callback?.({ not_loaded: true });
    },
    /** Whether anything follows Spook's settings right now. */
    followsSettings: () => settingsEvent !== undefined,
    /** Spook answers a new subscription to the batteries with this. */
    answer: (next: string[] | { fail: unknown }) => {
      batteries = next;
    },
  };
};

/** A new `hass`, as the frontend hands one out, with these states changed. */
export const withStates = (
  hass: HomeAssistant,
  ...states: HassEntity[]
): HomeAssistant => ({
  ...hass,
  states: {
    ...hass.states,
    ...Object.fromEntries(states.map((item) => [item.entity_id, item])),
  },
});
