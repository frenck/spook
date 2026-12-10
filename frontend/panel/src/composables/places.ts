/**
 * Which floors and areas are outside, for the Settings page.
 *
 * Asked with `spook/places/list`, and followed live: `spook/xray/subscribe`
 * ticks `floors` or `areas` once one is marked, by this page, another tab
 * or an AI agent, and once Home Assistant adds, renames, moves or removes
 * one. Then they are asked again. A change made here answers with all of
 * them, so it shows at once.
 */
import {
  fetchSpookPlaces,
  type SpookPlaces,
} from "@spook/shared/websocket/places-list";
import {
  setSpookPlaceOutside,
  type SpookPlaceKind,
} from "@spook/shared/websocket/places-update";
import { ref, watch } from "vue";
import { useHass } from "../hass";
import { useXrayFollow } from "./xray-follow";

/** The key of a floor or area in the set of what is being saved. */
export const placeKey = (kind: SpookPlaceKind, placeId: string) =>
  `${kind}:${placeId}`;

export const useSpookPlaces = () => {
  const hass = useHass();
  const {
    answer: places,
    problem,
    refresh,
  } = useXrayFollow<SpookPlaces>(
    fetchSpookPlaces,
    (tick) => tick.changed.includes("floors") || tick.changed.includes("areas"),
  );
  // The floors and areas whose switch waits for Home Assistant's answer.
  const busy = ref(new Set<string>());

  /** Marks a floor or an area, and shows every place as Spook answered. */
  const setOutside = async (
    kind: SpookPlaceKind,
    placeId: string,
    outside: boolean,
  ) => {
    const key = placeKey(kind, placeId);
    busy.value = new Set([...busy.value, key]);
    try {
      places.value = await setSpookPlaceOutside(
        hass.value,
        kind,
        placeId,
        outside,
      );
    } finally {
      const left = new Set(busy.value);
      left.delete(key);
      busy.value = left;
    }
  };

  // A floor or area added, renamed, moved or removed in Home Assistant,
  // before X-ray ticks about it. Any other `hass` asks nothing.
  watch([() => hass.value.floors, () => hass.value.areas], refresh);

  return { places, problem, busy, setOutside };
};
