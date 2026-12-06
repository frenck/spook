/**
 * `spook/local_icons/list`: the icons in `spook/icons/` of the
 * configuration, as path data. For every user: dashboards are.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { IconRecipe } from "./local-icons-compose";

export interface LocalIcon {
  /** The file's name without `.svg`: `boat` for `my:boat`. */
  name: string;
  /** The path data of the drawing, every path in the file in one. */
  path: string;
  /**
   * The light layer of a duotone icon: its see-through paths, which Home
   * Assistant draws at half strength. Only there when the file has one.
   */
  secondaryPath?: string;
  /** What the path is drawn in, from the file. */
  viewBox: string;
  /**
   * What the picker finds it by, apart from its name: lower case, more
   * words joined with hyphens. Only there when the file has any.
   */
  keywords?: string[];
  /**
   * The names it had before a rename. The set draws it for those too, so
   * a dashboard with an old name keeps working. The picker lists only its
   * name. Only there when it has any.
   */
  aliases?: string[];
  /** Where it came from, for one taken from another set, like Iconify's. */
  origin?: LocalIconOrigin;
  /**
   * How it was composed in the panel, for one that was. Only from
   * `spook/local_icons/inspect`: a dashboard never needs it.
   */
  recipe?: IconRecipe;
}

/** Where an icon came from. Only shown: the icon is the file's now. */
export interface LocalIconOrigin {
  /** Like `iconify:lucide:heater`. */
  source: string;
  /** Like `ISC`. */
  license?: string;
  /** Only a link to a web page. */
  license_url?: string;
  author?: string;
  author_url?: string;
}

export interface LocalIcons {
  /** Sorted by name. The files that cannot be used are left out. */
  icons: LocalIcon[];
}

export const fetchLocalIcons = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<LocalIcons> =>
  callSpookCommand<LocalIcons>(hass, "spook/local_icons/list");
