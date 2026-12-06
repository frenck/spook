/**
 * `spook/local_icons/delete`: removes the file of a `my:` icon from
 * `spook/icons/`. Administrators only. Fails with `not_found` or
 * `not_written`, like `spook/local_icons/update`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export const deleteLocalIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  name: string,
): Promise<null> =>
  callSpookCommand<null>(hass, "spook/local_icons/delete", { name });
