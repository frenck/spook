/**
 * `spook/local_icons/create`: saves a file as one of your icons, in
 * `spook/icons/`. Spook cleans it again: what the panel showed is never what
 * gets written. A picture is traced again, with the settings sent along.
 * Administrators only.
 *
 * For a file in the folder that Spook cannot use, the icon takes its place,
 * and the file is kept next to it as `<file>.original`.
 *
 * An icon of Iconify, like `lucide:heater`, is fetched by Spook again, and
 * saved with where it came from: the source, its licence and its maker.
 *
 * A recipe, an icon to start from and steps, is composed by Spook again,
 * and saved with the recipe in the file. One that replaces an icon keeps
 * the old names of that icon.
 *
 * Fails with why, as the error code: `invalid_name`, `taken`, `too_many`,
 * `not_found`, `not_written`, `folder`, the code of a file that cannot be
 * cleaned, like `text`, of Iconify not answering, like
 * `iconify_unreachable`, or of a recipe that makes no icon, like
 * `unknown_icon` or `own_base`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import {
  cleanFields,
  type IconSource,
  type TraceAsked,
} from "./local-icons-clean";
import type { ComposeDrawing, IconRecipe } from "./local-icons-compose";

/** A recipe to compose, with the icons of a set Spook cannot read itself. */
export interface ComposedSource {
  recipe: IconRecipe;
  drawings?: Record<string, ComposeDrawing>;
}

export interface LocalIconCreated {
  /** Its full name, like `my:heat-pump`. */
  icon: string;
}

export const createLocalIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  source: IconSource | { iconify: string } | ComposedSource,
  fields: {
    name: string;
    fit?: boolean;
    /** Only for a picture: how to trace it. */
    trace?: TraceAsked;
    /** Write over an icon of the same name. */
    replace?: boolean;
    keywords?: string[];
  },
): Promise<LocalIconCreated> =>
  callSpookCommand<LocalIconCreated>(hass, "spook/local_icons/create", {
    ...source,
    name: fields.name,
    replace: fields.replace ?? false,
    ...cleanFields({ fit: fields.fit, trace: fields.trace }),
    ...(fields.keywords?.length ? { keywords: fields.keywords } : {}),
  });
