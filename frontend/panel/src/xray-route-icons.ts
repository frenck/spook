/**
 * The icons of the nodes of a way, the same in the strip and in the list
 * beside it.
 */
import {
  ACCESS_POINT_ICON,
  NETWORK_SWITCH_ICON,
  type Icon,
} from "./spook-icons";
import type { Translate } from "./composables/strings";
import { deviceIconOf } from "./xray-area-icons";
import { WAY_ICONS } from "./xray-connections-icons";
import { routeRole, type RouteHop, type RouteRole } from "./xray-route";

const ROLE_ICONS: Record<RouteRole, Icon> = {
  access_point: ACCESS_POINT_ICON,
  switch: NETWORK_SWITCH_ICON,
};

/** The node at `index` of a way, from the device (0) toward Home Assistant. */
const nodeAt = (hops: readonly RouteHop[], index: number) =>
  index < hops.length ? hops[index]!.from : hops[index - 1]?.to;

/** The router's network a node is on, Wi-Fi or a cable, if it is. */
const routerWay = (
  hops: readonly RouteHop[],
  index: number,
): "wifi" | "wired" | undefined => {
  const protocol = (hops[index] ?? hops[index - 1])?.protocol;
  return protocol === "wifi" || protocol === "wired" ? protocol : undefined;
};

/**
 * Whether a node without a device goes by the name a router gives it, like
 * a FRITZ! in its mesh: the mesh has no other address for it.
 */
export const routerNamed = (
  hops: readonly RouteHop[],
  index: number,
): boolean =>
  !nodeAt(hops, index)?.stop && routerWay(hops, index) !== undefined;

/**
 * The icon of the node at `index`. A device on a router's way by what it is
 * there, an access point or a switch, whatever its entities
 * say: an access point's sensors make it no sensor. The picked device keeps its
 * own. A node without a device by its network's mark when a router names
 * it, else a question mark.
 */
export const routeNodeIcon = (
  hops: readonly RouteHop[],
  index: number,
  picked: string | undefined,
): Icon => {
  const node = nodeAt(hops, index);
  if (!node?.stop) {
    const way = routerWay(hops, index);
    return way ? WAY_ICONS[way] : "i-mdi-help";
  }

  const role = node.stop.id === picked ? undefined : routeRole(hops, index);
  return role
    ? ROLE_ICONS[role]
    : deviceIconOf({
        kind: node.stop.device.kind,
        domain: node.stop.device.domain,
        icon: node.stop.device.icon,
      });
};

/**
 * The role of the stop a hop ends at, in words: what its icon shows, for a
 * screen reader, which hears no icon. Empty when it has none, or it is the
 * picked device.
 */
export const routeRoleSentence = (
  hops: readonly RouteHop[],
  hopIndex: number,
  picked: string | undefined,
  t: Translate,
): string => {
  const index = hopIndex + 1;
  const node = nodeAt(hops, index);
  if (!node?.stop || node.stop.id === picked) {
    return "";
  }

  const role = routeRole(hops, index);
  return role ? t(`xray.focus.route.role.${role}`, { device: node.name }) : "";
};
