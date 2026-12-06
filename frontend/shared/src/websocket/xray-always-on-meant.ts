/**
 * `spook/xray/always_on_meant`: says a device is meant to be always on,
 * like the fridge, or not. Administrators only.
 *
 * It stays counted, and moves to the ones meant to be on. A device that is
 * not there fails with `not_found`. Ticks `energy` on
 * `spook/xray/subscribe`, so every open page asks again. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_always_on_meant.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export const setXrayAlwaysOnMeant = (
  hass: HomeAssistant,
  deviceId: string,
  meant: boolean,
): Promise<null> =>
  callSpookCommand<null>(hass, "spook/xray/always_on_meant", {
    device_id: deviceId,
    meant,
  });
