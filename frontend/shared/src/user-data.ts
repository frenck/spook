/**
 * What Spook keeps for each user on their own, like whether Spook helps in
 * their code editor.
 *
 * Kept in Home Assistant's own store for that, under the key `spook`: the
 * store its frontend keeps a user's own choices in, like the order of their
 * sidebar (`frontend/set_user_data`). It follows the user from browser to
 * browser, every user can change their own, and nobody else's. Spook's
 * backend has no part in it.
 */
import type { HomeAssistant } from "./hass";

/** The key in Home Assistant's store of each user. */
export const USER_DATA_KEY = "spook";

/** What Spook keeps per user. A missing one is the default. */
export interface SpookUserData {
  /** Whether Spook helps in the code editor. On unless switched off. */
  code_editor?: boolean;
  /**
   * The theme of the code editor alone: the name of an installed theme, or
   * `default` for Home Assistant's own. Missing: the theme of the page.
   */
  code_editor_theme?: string;
  /** The code editor light or dark. Missing: as the page is. */
  code_editor_mode?: CodeEditorMode;
  /** One switch for each part of Spook's help: see `CODE_EDITOR_PARTS`. */
  code_editor_entity_names?: boolean;
  code_editor_area_names?: boolean;
  code_editor_device_names?: boolean;
  code_editor_floor_names?: boolean;
  code_editor_label_names?: boolean;
  code_editor_icon_previews?: boolean;
  code_editor_color_previews?: boolean;
  code_editor_template_checks?: boolean;
  code_editor_live_triggers?: boolean;
}

/**
 * The parts of Spook's help in the code editor that each user can switch
 * off on their own, under the switch of it all. Kept as `code_editor_`
 * and the part. Each on unless switched off: a user who never saw these
 * switches keeps everything.
 *
 * Only what shows up by itself, while somebody types or reads. What
 * shows only when asked, like a hover, a completion or Ctrl select, has
 * no switch: it is never in the way.
 */
export const CODE_EDITOR_PARTS = [
  "entity_names",
  "area_names",
  "device_names",
  "floor_names",
  "label_names",
  "icon_previews",
  "color_previews",
  "template_checks",
  "live_triggers",
] as const;

export type CodeEditorPart = (typeof CODE_EDITOR_PARTS)[number];

/** The key a part of the code editor is kept under. */
export const codeEditorPartKey = (part: CodeEditorPart) =>
  `code_editor_${part}` as const;

export type CodeEditorMode = "light" | "dark";

/** Home Assistant's name for its own theme, in `hass.themes.theme` too. */
export const DEFAULT_THEME = "default";

/** What is kept, minus what makes no sense, like a value set by hand. */
export const readUserData = (value: unknown): SpookUserData =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as SpookUserData)
    : {};

/** Whether Spook helps in the code editor of this user. */
export const codeEditorOn = (data: SpookUserData): boolean =>
  data.code_editor !== false;

/**
 * Whether this part of Spook's help is switched on for this user. On its
 * own: whether Spook helps at all is `codeEditorOn`.
 */
export const codeEditorPartOn = (
  data: SpookUserData,
  part: CodeEditorPart,
): boolean => data[codeEditorPartKey(part)] !== false;

/** The theme of the code editor of this user, unless it follows the page. */
export const codeEditorTheme = (data: SpookUserData): string | undefined =>
  typeof data.code_editor_theme === "string" && data.code_editor_theme
    ? data.code_editor_theme
    : undefined;

/** Light or dark for the code editor of this user, unless it follows the page. */
export const codeEditorMode = (
  data: SpookUserData,
): CodeEditorMode | undefined =>
  data.code_editor_mode === "light" || data.code_editor_mode === "dark"
    ? data.code_editor_mode
    : undefined;

/**
 * Calls back with what is kept for the signed in user, right away and on
 * every change, from any browser. Resolves with what stops it.
 */
export const subscribeSpookUserData = (
  hass: Pick<HomeAssistant, "connection">,
  callback: (data: SpookUserData) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<{ value: unknown }>(
    (event) => callback(readUserData(event.value)),
    { type: "frontend/subscribe_user_data", key: USER_DATA_KEY },
  );

/**
 * Keeps this for the signed in user. Replaces all of it: pass what was
 * kept, with the change.
 */
export const saveSpookUserData = (
  hass: Pick<HomeAssistant, "callWS">,
  data: SpookUserData,
): Promise<void> =>
  hass.callWS<void>({
    type: "frontend/set_user_data",
    key: USER_DATA_KEY,
    value: data,
  });
