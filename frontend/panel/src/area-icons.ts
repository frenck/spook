/**
 * The icon of an area or a floor that X-ray draws: the one somebody gave
 * it, any icon Home Assistant can draw, or Home Assistant's own icon for an
 * area without one. `XrayIcon` draws both kinds.
 */
import { isIcon } from "./sidebar";

/** The icon for an area without one, or with one Home Assistant cannot draw. */
export const AREA_ICON_FALLBACK = "i-mdi-texture-box";

export const areaIcon = (icon: string | null | undefined): string =>
  icon && isIcon(icon) ? icon : AREA_ICON_FALLBACK;
