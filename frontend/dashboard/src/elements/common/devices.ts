/**
 * What the cards that list devices say about one: its name and its area.
 */
import type {
  HassDeviceRegistryEntry,
  HomeAssistant,
} from "@spook/shared/hass";

/** The name somebody gave a device, else the one its integration gave it. */
export const deviceName = (
  device: HassDeviceRegistryEntry | undefined,
): string | undefined => device?.name_by_user || device?.name || undefined;

/**
 * The area a device is in, the way Home Assistant counts it: its own, or
 * else, for a device that is part of another, the area of that one
 * (`devicesInEffectiveArea` in Home Assistant's frontend).
 */
export const deviceAreaId = (
  hass: HomeAssistant,
  device: HassDeviceRegistryEntry | undefined,
): string | undefined => {
  const parent = device?.parent_device_id
    ? hass.devices[device.parent_device_id]
    : undefined;
  return device?.area_id ?? parent?.area_id ?? undefined;
};

/** The name of the area a device is in, when it is in one. */
export const deviceAreaName = (
  hass: HomeAssistant,
  device: HassDeviceRegistryEntry | undefined,
): string | undefined => {
  const areaId = deviceAreaId(hass, device);
  return areaId ? hass.areas[areaId]?.name : undefined;
};

/**
 * The area when it says something the name does not already, like "Kitchen"
 * next to "Kitchen lamp".
 */
export const areaWorthSaying = (
  name: string,
  area: string | undefined,
): string | undefined =>
  area && !name.toLowerCase().includes(area.toLowerCase()) ? area : undefined;
