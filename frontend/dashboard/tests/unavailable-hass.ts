/**
 * A Home Assistant with devices that dropped off, for the unavailable
 * devices card and badge: `spook/unavailable_devices/subscribe` answers, and
 * a test sends it what Spook would.
 */
import { vi } from "vitest";
import type {
  HassAreaRegistryEntry,
  HassDeviceRegistryEntry,
  HomeAssistant,
} from "@spook/shared/hass";
import type {
  SpookUnavailableDevices,
  SpookUnavailableDevicesEvent,
  UnavailableDevice,
} from "@spook/shared/websocket/unavailable-devices-subscribe";
import { fakeHass } from "../../shared/tests/fake-hass";

/** The time the tests take as now. */
export const NOW = Date.parse("2026-11-29T12:00:00Z");

const HOUR = 60 * 60 * 1000;

/** A moment this many hours before now, the way Spook writes one. */
export const hoursAgo = (hours: number): string =>
  new Date(NOW - hours * HOUR).toISOString();

/** A device on the row of another, gone this many hours. */
export const member = (deviceId: string, hours: number, domain = "mqtt") => ({
  device_id: deviceId,
  domain,
  since: hoursAgo(hours),
});

export const gone = (
  deviceId: string,
  hours: number,
  extra: Partial<UnavailableDevice> = {},
): UnavailableDevice => ({
  device_id: deviceId,
  domain: "mqtt",
  since: hoursAgo(hours),
  behind: [],
  ...extra,
});

/** What Spook sends, settled, with Spook's label. */
export const event = (
  extra: Partial<SpookUnavailableDevices> = {},
): SpookUnavailableDevices => ({
  settled: true,
  label: { label_id: "excluded_from_spook", name: "Excluded from Spook" },
  devices: [],
  integrations: [],
  ...extra,
});

export interface Home {
  devices?: HassDeviceRegistryEntry[];
  areas?: HassAreaRegistryEntry[];
  admin?: boolean;
  refuse?: unknown;
}

export const unavailableHass = ({
  devices = [],
  areas = [],
  admin = true,
  refuse,
}: Home = {}) => {
  let send: ((event: SpookUnavailableDevicesEvent) => void) | undefined;

  const hass: HomeAssistant = fakeHass({
    user: { id: "abc", name: "Someone", is_admin: admin },
    devices: Object.fromEntries(devices.map((item) => [item.id, item])),
    areas: Object.fromEntries(areas.map((item) => [item.area_id, item])),
    connection: {
      ...fakeHass().connection,
      subscribeMessage: vi.fn(async (callback) => {
        if (refuse !== undefined) {
          throw refuse;
        }
        send = callback as (event: SpookUnavailableDevicesEvent) => void;
        return async () => {
          send = undefined;
        };
      }) as HomeAssistant["connection"]["subscribeMessage"],
    },
    localize: vi.fn((key: string, values?: Record<string, unknown>) => {
      if (key === "component.mqtt.title") {
        return "MQTT";
      }
      return values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`;
    }),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });

  return {
    hass,
    /** Spook says what is gone now. */
    send: (next: SpookUnavailableDevices) => send?.(next),
    /** Spook unloads. */
    unload: () => send?.({ not_loaded: true }),
  };
};
