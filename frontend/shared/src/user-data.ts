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
}

/** What is kept, minus what makes no sense, like a value set by hand. */
export const readUserData = (value: unknown): SpookUserData =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as SpookUserData)
    : {};

/** Whether Spook helps in the code editor of this user. */
export const codeEditorOn = (data: SpookUserData): boolean =>
  data.code_editor !== false;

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
