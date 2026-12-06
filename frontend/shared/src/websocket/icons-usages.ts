/**
 * `spook/icons/usages`: where every icon of the home is used, by the icon
 * it draws, for the Icons tab. Administrators only. Kept by Spook until
 * something changes it, so ask once per visit. See
 * `custom_components/spook/ectoplasms/spook/websocket/icons_usages.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What kind of place, in the order the Icons tab lists them. */
export const ICON_USAGE_KINDS = [
  "dashboard",
  "sidebar",
  "automation",
  "script",
  "entity",
  "helper",
  "zone",
  "area",
  "floor",
  "label",
  "category",
  "customize",
  "customize_domain",
] as const;

export type IconUsageKind = (typeof ICON_USAGE_KINDS)[number];

/** One place an icon is used in. */
export interface IconUsage {
  kind: IconUsageKind;
  /** Like `light.kitchen`, the URL path of a dashboard, or an area's ID. */
  id: string;
  /** What a person knows it by. */
  name: string;
  /** The page of Home Assistant where it changes, when there is one. */
  edit_url?: string;
  /** The view of a dashboard, the scope of a category. */
  where?: string;
  /** What was written, when another name draws this icon: an old `my:` name. */
  as?: string;
}

export interface IconUsages {
  /** By the icon drawn, like `mdi:lamp`. An icon nothing uses is not here. */
  icons: Record<string, IconUsage[]>;
  /** The dashboards that could not be read: an icon may be used there too. */
  not_read: string[];
}

export const getIconUsages = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<IconUsages> =>
  callSpookCommand<IconUsages>(hass, "spook/icons/usages");
