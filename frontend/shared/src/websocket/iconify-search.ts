/**
 * `spook/iconify/search`: searches Iconify, and hands out each icon as
 * Spook cleaned it, path data only. What is typed goes to Iconify, and
 * nothing else. Administrators only.
 *
 * An icon that cannot be one comes with why, in `refused`, not as an error.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { CleaningRefusal } from "./local-icons-clean";

/** How many pages a search has at most. */
export const ICONIFY_PAGES = 10;

export interface IconifyResult {
  /** Like `lucide:heater`. */
  icon: string;
  /** The name of its set, like `Lucide`. */
  set: string;
  /** Like `ISC`. */
  license: string;
  license_url?: string;
  /** Cleaned, on the 24 grid. Left out when it was refused. */
  path?: string;
  secondaryPath?: string;
  refused?: CleaningRefusal;
}

export interface IconifyResults {
  icons: IconifyResult[];
  /** Whether a next page has more. */
  more: boolean;
}

export const searchIconify = (
  hass: Pick<HomeAssistant, "callWS">,
  query: string,
  options: {
    /** From 0. */
    page?: number;
    /** Only these sets, by prefix. Left out, all Spook takes from. */
    sets?: string[];
  } = {},
): Promise<IconifyResults> =>
  callSpookCommand<IconifyResults>(hass, "spook/iconify/search", {
    query,
    page: options.page ?? 0,
    ...(options.sets ? { sets: options.sets } : {}),
  });
