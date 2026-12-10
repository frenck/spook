/**
 * How each device reaches Home Assistant, followed live while the
 * Connections lens shows it: the whole home, one floor or one room.
 *
 * Asks `spook/xray/connections` again on every tick that says `links`,
 * `devices`, `floors`, `areas`, `entities` or `zigbee2mqtt_routes`, whatever
 * areas it names. `zigbee2mqtt_routes`, because routes Zigbee2MQTT gave
 * again, the same but newer, tick no `links`: only their age moved.
 * `entities`, because a device with more entities can take the lead of its
 * twin, and the answer names devices as the overview draws them. The backend
 * reads the whole home at every ask and cuts the scope from it, so a
 * device that moved, or a room on another floor, changes what a floor
 * says too. Asking once too often is cheaper than a line to a room that
 * is gone.
 *
 * Asking reads what the networks hold right now. It never makes one look
 * again sooner. A hop measured again at the same strength ticks nothing:
 * its age moves on at the next ask.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotFound } from "@spook/shared/websocket/command";
import {
  fetchXrayConnections,
  type XrayConnections,
  type XrayConnectionsScope,
} from "@spook/shared/websocket/xray-connections";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { useXrayFollow } from "./xray-follow";

/** What a tick says changed that changes what the lens shows. */
const CONNECTIONS_CHANGE = new Set([
  "links",
  "devices",
  "floors",
  "areas",
  "entities",
  "zigbee2mqtt_routes",
]);

/** Whether a tick changes what the Connections lens shows. */
export const connectionsMatter = (tick: XrayTick): boolean =>
  tick.changed.some((what) => CONNECTIONS_CHANGE.has(what));

/**
 * Follow the Connections of one scope. `connections` is null for a floor
 * or room that is not there, undefined until the first answer.
 */
export const useXrayConnections = (scope: XrayConnectionsScope) => {
  const ask = (hass: HomeAssistant): Promise<XrayConnections | null> =>
    fetchXrayConnections(hass, scope).catch((error: unknown) => {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    });

  const {
    answer: connections,
    problem,
    retrying,
    retry,
  } = useXrayFollow(ask, connectionsMatter);

  return { connections, problem, retrying, retry };
};
