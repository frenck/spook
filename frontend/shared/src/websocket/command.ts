/**
 * What every websocket command of Spook shares, on the frontend side.
 *
 * Each command has a small file of its own next to this one, with the shape
 * of its answer and a function that asks it. The backend twin of a command
 * lives under `custom_components/spook/ectoplasms/<domain>/websocket/`.
 */
import type { HomeAssistant } from "../hass";

/**
 * The name of a command. Names follow the rule in
 * `custom_components/spook/base/websocket.py`: `spook/<area>/<verb>`, or
 * `spook/<name>` for the few about Spook as a whole.
 */
export type SpookCommandType = `spook/${string}`;

/** The error code of a command called while Spook is not loaded. */
export const ERR_NOT_LOADED = "not_loaded";

/** How a websocket command fails: Home Assistant rejects with this. */
export interface WebSocketError {
  code: string;
  message: string;
}

/** Sends one of Spook's commands, and resolves with its answer. */
export const callSpookCommand = <Result>(
  hass: Pick<HomeAssistant, "callWS">,
  type: SpookCommandType,
  fields: Record<string, unknown> = {},
): Promise<Result> => hass.callWS<Result>({ ...fields, type });

/**
 * Whether a command failed because Spook is not loaded, like while it
 * reloads. Worth telling apart: it is not broken, and asking again later
 * works.
 */
export const isNotLoaded = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as Partial<WebSocketError>).code === ERR_NOT_LOADED;

/** The error code of a command asked about something that is not there. */
export const ERR_NOT_FOUND = "not_found";

/**
 * Whether a command failed because what it was asked about does not exist,
 * like an area or a device that was removed. Asking again does not help.
 */
export const isNotFound = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as Partial<WebSocketError>).code === ERR_NOT_FOUND;

/**
 * The error code of a command that hands something to VS Code, in a home
 * that takes VS Code from nowhere. Spook's panel, under Settings, changes it.
 */
export const ERR_VSCODE_NOWHERE = "vscode_access_nowhere";

/** Whether a command failed because this home takes VS Code from nowhere. */
export const isVSCodeNowhere = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as Partial<WebSocketError>).code === ERR_VSCODE_NOWHERE;
