/**
 * The marks of the ways a device talks, in the Connections lens. Spook's
 * own where the set has one.
 */
import { MESH_BRIDGE_ICON, THREAD_ICON, type Icon } from "./spook-icons";
import type { Way } from "./xray-connections";

export const WAY_ICONS: Record<Way, Icon> = {
  zigbee: "i-mdi-zigbee",
  zwave: "i-mdi-z-wave",
  thread: THREAD_ICON,
  bluetooth: "i-mdi-bluetooth",
  wifi: "i-mdi-wifi",
  hub: MESH_BRIDGE_ICON,
  unread: "i-mdi-help-circle-outline",
};
