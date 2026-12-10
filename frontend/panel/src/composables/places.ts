/**
 * Which floors and areas are outside, for the Settings page.
 *
 * Asked with `spook/places/list`, and followed live: `spook/xray/subscribe`
 * ticks `floors` or `areas` once one is marked, by this page, another tab
 * or an AI agent, and once Home Assistant adds, renames, moves or removes
 * one. Then they are asked again. A change made here answers with all of
 * them, so it shows at once.
 *
 * A mark asked while Spook reloads, or Home Assistant starts, is not
 * refused, only asked too early: the switch keeps waiting, and the mark is
 * asked again in a moment, like any other switch of the Settings page.
 */
import {
  fetchSpookPlaces,
  type SpookPlaces,
} from "@spook/shared/websocket/places-list";
import {
  setSpookPlaceOutside,
  type SpookPlaceKind,
} from "@spook/shared/websocket/places-update";
import type { HomeAssistant } from "@spook/shared/hass";
import { onScopeDispose, ref, watch, type ShallowRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER } from "./rules";
import { useXrayFollow } from "./xray-follow";

/** The key of a floor or area in the set of what is being saved. */
export const placeKey = (kind: SpookPlaceKind, placeId: string) =>
  `${kind}:${placeId}`;

/**
 * Marks a floor or an area, and answers with every place as Spook holds
 * them. Asked too early, it asks again in a moment, until `gone` says the
 * page went: then it answers nothing. Throws when Home Assistant refuses.
 */
export const markPlaceOnceLoaded = async (
  hass: ShallowRef<HomeAssistant>,
  kind: SpookPlaceKind,
  placeId: string,
  outside: boolean,
  gone: () => boolean,
): Promise<SpookPlaces | undefined> => {
  for (;;) {
    try {
      return await setSpookPlaceOutside(hass.value, kind, placeId, outside);
    } catch (error) {
      if (problemOf(error) !== "not_loaded") {
        throw error;
      }
    }

    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER));
    if (gone()) {
      return undefined;
    }
  }
};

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
  // The page went: a mark asked too early is not asked again.
  let gone = false;
  onScopeDispose(() => (gone = true));

  /** Marks a floor or an area, and shows every place as Spook answered. */
  const setOutside = async (
    kind: SpookPlaceKind,
    placeId: string,
    outside: boolean,
  ) => {
    const key = placeKey(kind, placeId);
    busy.value = new Set([...busy.value, key]);
    try {
      const answer = await markPlaceOnceLoaded(
        hass,
        kind,
        placeId,
        outside,
        () => gone,
      );
      if (answer) {
        places.value = answer;
      }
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
