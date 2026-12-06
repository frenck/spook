/**
 * `spook/iconify/sets`: the sets Spook takes icons from, from Iconify, with
 * their licence and maker. Colour and emoji sets are left out: Home
 * Assistant draws an icon in one colour. Administrators only.
 *
 * Spook asks Iconify, the browser never does. Fails with
 * `iconify_unreachable` while Iconify cannot be reached.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export interface IconifySet {
  /** Like `lucide`. */
  prefix: string;
  /** Like `Lucide`. */
  name: string;
  /** How many icons it has. */
  total: number;
  /** Like `ISC` or `Apache 2.0`. */
  license: string;
  /** Only a link to a web page, and only when Iconify has one. */
  license_url?: string;
  author: string;
  author_url?: string;
}

export interface IconifySets {
  /** By name. */
  sets: IconifySet[];
}

export const fetchIconifySets = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<IconifySets> =>
  callSpookCommand<IconifySets>(hass, "spook/iconify/sets");
