/**
 * `spook/places/update`: marks a floor or an area as outside, or takes that
 * back. Administrators only.
 *
 * Answers with every floor and area as they are now, the answer of
 * `spook/places/list`. A floor or area that is not there fails with
 * `not_found`. Ticks `floors` or `areas` on `spook/xray/subscribe`, so an
 * open X-ray asks again. See
 * `custom_components/spook/ectoplasms/spook/websocket/places_update.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookPlaces } from "./places-list";

/** What can be marked outside. */
export type SpookPlaceKind = "floor" | "area";

export const setSpookPlaceOutside = (
  hass: HomeAssistant,
  kind: SpookPlaceKind,
  placeId: string,
  outside: boolean,
): Promise<SpookPlaces> =>
  callSpookCommand<SpookPlaces>(hass, "spook/places/update", {
    kind,
    // Not `id`: that is the number of the message itself.
    place_id: placeId,
    outside,
  });
