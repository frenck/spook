/**
 * `spook/local_icons/update`: changes the keywords or the name of a `my:`
 * icon, in its file. Administrators only.
 *
 * A renamed icon keeps its old name as an alias, inside the file. What is
 * left out stays as it is in the file now. Fails with `not_found`,
 * `invalid_name`, `name_taken`, `too_big` or `not_written`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand, type WebSocketError } from "./command";
import type { LocalIcon } from "./local-icons-list";

/** What can change. */
export interface LocalIconChange {
  /** Its new name, like `sailboat`: lower case, digits, hyphens. */
  new_name?: string;
  /** Every keyword it should have, in place of what it had. */
  keywords?: string[];
}

/** Why a change was not made. */
export type LocalIconRefusal =
  "not_found" | "invalid_name" | "name_taken" | "too_big" | "not_written";

const REFUSALS: readonly string[] = [
  "not_found",
  "invalid_name",
  "name_taken",
  "too_big",
  "not_written",
] satisfies LocalIconRefusal[];

/** Why a change or a delete was refused, or undefined for anything else. */
export const localIconRefusalOf = (
  error: unknown,
): LocalIconRefusal | undefined => {
  const code = (error as Partial<WebSocketError> | null)?.code;
  return typeof code === "string" && REFUSALS.includes(code)
    ? (code as LocalIconRefusal)
    : undefined;
};

/** Resolves with the icon as the folder has it after. */
export const updateLocalIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  name: string,
  change: LocalIconChange,
): Promise<{ icon: LocalIcon }> =>
  callSpookCommand<{ icon: LocalIcon }>(hass, "spook/local_icons/update", {
    ...change,
    name,
  });
