/**
 * Which floors and areas are outside, for the Settings page.
 *
 * Asked with `spook/places/list`. Every change answers with all of them, so
 * it shows at once. Home Assistant sends new areas and floors when one is
 * added, renamed, moved or removed: then they are asked again.
 */
import {
  fetchSpookPlaces,
  type SpookPlaces,
} from "@spook/shared/websocket/places-list";
import {
  setSpookPlaceOutside,
  type SpookPlaceKind,
} from "@spook/shared/websocket/places-update";
import { onScopeDispose, ref, shallowRef, watch } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/** The key of a floor or area in the set of what is being saved. */
export const placeKey = (kind: SpookPlaceKind, placeId: string) =>
  `${kind}:${placeId}`;

export const useSpookPlaces = () => {
  const hass = useHass();
  const places = shallowRef<SpookPlaces>();
  const problem = ref<RulesProblem>();
  // The floors and areas whose switch waits for Home Assistant's answer.
  const busy = ref(new Set<string>());

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts up for every ask and every change, so an answer that arrives
  // after a newer one is dropped.
  let generation = 0;

  const read = async () => {
    const current = ++generation;
    clearTimeout(retryTimer);
    retryTimer = undefined;

    try {
      const answer = await fetchSpookPlaces(hass.value);
      if (current !== generation || stopped) {
        return;
      }
      places.value = answer;
      problem.value = undefined;
    } catch (error) {
      if (current !== generation || stopped) {
        return;
      }
      problem.value = problemOf(error);
      // Spook on its way, like while it reloads: asked again in a moment.
      if (problem.value !== "failed") {
        retryTimer = setTimeout(() => void read(), RETRY_AFTER);
      }
    }
  };

  /** Marks a floor or an area, and shows every place as Spook answered. */
  const setOutside = async (
    kind: SpookPlaceKind,
    placeId: string,
    outside: boolean,
  ) => {
    const key = placeKey(kind, placeId);
    busy.value = new Set([...busy.value, key]);
    try {
      const answer = await setSpookPlaceOutside(
        hass.value,
        kind,
        placeId,
        outside,
      );
      if (!stopped) {
        ++generation;
        places.value = answer;
        problem.value = undefined;
      }
    } finally {
      const left = new Set(busy.value);
      left.delete(key);
      busy.value = left;
    }
  };

  void read();

  // A floor or area added, renamed, moved or removed in Home Assistant.
  // Any other `hass` keeps the same ones, and asks nothing.
  watch([() => hass.value.floors, () => hass.value.areas], () => void read());

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
  });

  return { places, problem, busy, setOutside };
};
