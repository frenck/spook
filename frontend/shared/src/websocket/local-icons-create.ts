/**
 * `spook/local_icons/create`: saves an SVG file as one of your icons, in
 * `spook/icons/`. Spook cleans it again: what the panel showed is never what
 * gets written. Administrators only.
 *
 * For a file in the folder that Spook cannot use, the icon takes its place,
 * and the file is kept next to it as `<file>.original`.
 *
 * An icon of Iconify, like `lucide:heater`, is fetched by Spook again, and
 * saved with where it came from: the source, its licence and its maker.
 *
 * Fails with why, as the error code: `invalid_name`, `taken`, `too_many`,
 * `not_found`, `not_written`, `folder`, the code of a file that cannot be
 * cleaned, like `text`, or of Iconify not answering, like
 * `iconify_unreachable`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { IconSource } from "./local-icons-clean";

export interface LocalIconCreated {
  /** Its full name, like `my:heat-pump`. */
  icon: string;
}

export const createLocalIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  source: IconSource | { iconify: string },
  fields: {
    name: string;
    fit?: boolean;
    /** Write over an icon of the same name. */
    replace?: boolean;
    keywords?: string[];
  },
): Promise<LocalIconCreated> =>
  callSpookCommand<LocalIconCreated>(hass, "spook/local_icons/create", {
    ...source,
    name: fields.name,
    replace: fields.replace ?? false,
    ...(fields.fit === undefined ? {} : { fit: fields.fit }),
    ...(fields.keywords?.length ? { keywords: fields.keywords } : {}),
  });
