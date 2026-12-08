/**
 * `spook/xray/links`: the real links of the whole home. Who talks to whom,
 * how well, since when, as each network knows it. Administrators only, like
 * the rest of X-ray.
 *
 * What the networks hold right now: asking makes no network look again.
 * Ask again on a tick of `spook/xray/subscribe` that says `links`. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_links.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type {
  XrayLinkSource,
  XrayLinkStrength,
  XrayMeasured,
  XrayRealLink,
} from "./xray-focus";

/**
 * How well a device's last message arrived at Home Assistant. Not a route:
 * in a mesh, only the last hop. See `Signal` in
 * `custom_components/spook/xray/links/link.py`.
 */
export interface XraySignal {
  /** Null for a node Home Assistant has no device for. */
  device: string | null;
  node: string;
  protocol: string;
  source: string;
  entry_id: string;
  strength: XrayLinkStrength;
  value: number | null;
  unit: string | null;
  rssi: number | null;
  measured: XrayMeasured;
  /**
   * The network's own word for how the device reaches it, when it says one
   * and no number. Like a Hue Bridge: `reached`, `issue`, `one_way` or
   * `unreachable`. Null when it says a number instead.
   */
  status: XraySignalStatus | null;
}

/** The words a network may say instead of a number. */
export type XraySignalStatus = "reached" | "issue" | "one_way" | "unreachable";

export interface XrayLinks {
  links: XrayRealLink[];
  signals: XraySignal[];
  /** Every network set up, and its `problem` when it could not be read. */
  sources: XrayLinkSource[];
}

export const fetchXrayLinks = (hass: HomeAssistant): Promise<XrayLinks> =>
  callSpookCommand<XrayLinks>(hass, "spook/xray/links");
