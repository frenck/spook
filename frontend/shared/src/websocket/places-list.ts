/**
 * `spook/places/list`: every floor and area, with which of them are
 * outside, like the garden, the porch or the shed. Administrators only.
 *
 * In Home Assistant's own order of floors, and of areas. An area marked
 * itself is outside by `area`. An area on a floor marked outside is
 * outside by `floor`: a floor marks all its areas. See
 * `custom_components/spook/ectoplasms/spook/websocket/places_list.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayOutsideFrom } from "./xray-overview";

export interface SpookPlaceFloor {
  id: string;
  name: string;
  level: number | null;
  icon: string | null;
  /** Whether somebody marked the floor as outside. */
  outside: boolean;
}

export interface SpookPlaceArea {
  id: string;
  name: string;
  /** The floor it is on, null for none. */
  floor: string | null;
  icon: string | null;
  /** Whether it is outside, marked itself or by its floor. */
  outside: boolean;
  /** Why it is outside, null while it is not. */
  outside_from: XrayOutsideFrom | null;
}

export interface SpookPlaces {
  floors: SpookPlaceFloor[];
  areas: SpookPlaceArea[];
}

export const fetchSpookPlaces = (hass: HomeAssistant): Promise<SpookPlaces> =>
  callSpookCommand<SpookPlaces>(hass, "spook/places/list");
