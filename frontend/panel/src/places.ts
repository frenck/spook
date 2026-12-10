/**
 * The floors and areas of the Settings page's Outside part, grouped the way
 * it shows them: each floor with its areas, in Home Assistant's order, and
 * the areas on no floor in a group of their own, last.
 */
import type {
  SpookPlaceArea,
  SpookPlaceFloor,
  SpookPlaces,
} from "@spook/shared/websocket/places-list";

export interface PlaceGroup {
  /** The floor, undefined for the group of areas on no floor. */
  floor: SpookPlaceFloor | undefined;
  areas: SpookPlaceArea[];
}

export const groupPlaces = (places: SpookPlaces): PlaceGroup[] => {
  const groups = new Map<string, PlaceGroup>(
    places.floors.map((floor) => [floor.id, { floor, areas: [] }]),
  );
  const noFloor: SpookPlaceArea[] = [];

  for (const area of places.areas) {
    // A floor that is not in the list is no floor to group under.
    const group = area.floor === null ? undefined : groups.get(area.floor);
    if (group) {
      group.areas.push(area);
    } else {
      noFloor.push(area);
    }
  }

  return [
    ...groups.values(),
    ...(noFloor.length > 0 ? [{ floor: undefined, areas: noFloor }] : []),
  ];
};

/** Whether an area's switch is held on by its floor, not by itself. */
export const outsideByFloor = (area: {
  outside_from: string | null;
}): boolean => area.outside_from === "floor";
