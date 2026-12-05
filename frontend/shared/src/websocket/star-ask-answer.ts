/**
 * `spook/star_ask/answer`: the user answered the ask for a star, for good.
 * A star or a no thanks, Spook keeps only that they answered, and never
 * asks that user again, on any device. Administrators only.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export const answerSpookStarAsk = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<null> => callSpookCommand<null>(hass, "spook/star_ask/answer");
