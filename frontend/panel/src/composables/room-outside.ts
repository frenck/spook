/**
 * Whether the room open in X-ray is outside, like a garden or a porch:
 * read from the overview the page has, written with `spook/places/update`.
 * Spook ticks then, and the overview says it.
 *
 * Held by the room page, not by its switch. While Spook reloads, the page
 * shows that in place of the room, and the switch goes with it. A mark
 * still waiting is asked again once Spook is back, like a field of the
 * Settings page. Only leaving the room lets it go.
 */
import type { XrayArea } from "@spook/shared/websocket/xray-overview";
import {
  computed,
  inject,
  onScopeDispose,
  provide,
  ref,
  watch,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import { useHass } from "../hass";
import { markPlaceOnceLoaded } from "./places";

export interface RoomOutside {
  /** Whether the room is outside, as Spook answered or the overview says. */
  outside: ComputedRef<boolean>;
  /** Outside by its floor: the room's own switch changes nothing then. */
  byFloor: ComputedRef<boolean>;
  /** A mark is on its way, or waits for Spook to be back. */
  saving: Ref<boolean>;
  /** Marks the room, or takes it back. Throws when Home Assistant refuses. */
  markOutside: (wanted: boolean) => Promise<void>;
}

const ROOM_OUTSIDE: InjectionKey<RoomOutside> = Symbol("spook-room-outside");

/** For the room page: holds the room's mark for every switch below it. */
export const provideRoomOutside = (
  areaId: string,
  place: ComputedRef<XrayArea | undefined>,
): void => {
  const hass = useHass();
  // What Spook answered, until the overview says it: Spook ticks a moment
  // later. Its answer, not the wish: taking back an area on a floor that
  // is outside leaves it outside, by its floor.
  const saved = ref<Pick<XrayArea, "outside" | "outside_from">>();
  const saving = ref(false);
  // The room went: a mark asked too early is not asked again.
  let gone = false;
  onScopeDispose(() => (gone = true));

  watch(
    () => [place.value?.outside, place.value?.outside_from],
    () => (saved.value = undefined),
  );

  const outside = computed(
    () => saved.value?.outside ?? place.value?.outside ?? false,
  );
  const byFloor = computed(
    () => (saved.value ?? place.value)?.outside_from === "floor",
  );

  const markOutside = async (wanted: boolean) => {
    saving.value = true;
    try {
      const answer = await markPlaceOnceLoaded(
        hass,
        "area",
        areaId,
        wanted,
        () => gone,
      );
      if (!answer) {
        return;
      }

      const area = answer.areas.find((one) => one.id === areaId);
      saved.value = area
        ? { outside: area.outside, outside_from: area.outside_from }
        : { outside: wanted, outside_from: wanted ? "area" : null };
    } finally {
      saving.value = false;
    }
  };

  provide(ROOM_OUTSIDE, { outside, byFloor, saving, markOutside });
};

/** For the switch: the mark of the room page it is on. */
export const useRoomOutside = (): RoomOutside => {
  const held = inject(ROOM_OUTSIDE);
  if (!held) {
    throw new Error("The Outside switch needs the room page around it");
  }
  return held;
};
