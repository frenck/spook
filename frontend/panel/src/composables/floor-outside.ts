/**
 * Whether the floor open in X-ray is outside, like a yard: read from the
 * overview the page has, written with `spook/places/update`. Every area on
 * it is outside then too.
 *
 * Held by the floor page, not by its switch, as `room-outside.ts` does for
 * a room. While Spook reloads, the page shows that in place of the floor,
 * and the switch goes with it. A mark still waiting is asked again once
 * Spook is back. Only leaving the floor lets it go.
 */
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
import type { DrawnFloor } from "../xray";
import { markPlaceOnceLoaded } from "./places";

export interface FloorOutside {
  /** Whether the floor is outside, as Spook answered or the overview says. */
  outside: ComputedRef<boolean>;
  /** A mark is on its way, or waits for Spook to be back. */
  saving: Ref<boolean>;
  /** Marks the floor, or takes it back. Throws when Home Assistant refuses. */
  markOutside: (wanted: boolean) => Promise<void>;
}

const FLOOR_OUTSIDE: InjectionKey<FloorOutside> = Symbol("spook-floor-outside");

/** For the floor page: holds the floor's mark for every switch below it. */
export const provideFloorOutside = (
  floorId: string,
  floor: ComputedRef<DrawnFloor | undefined>,
): void => {
  const hass = useHass();
  // What Spook answered, until the overview says it: Spook ticks a moment
  // later.
  const saved = ref<boolean>();
  const saving = ref(false);
  // The floor went: a mark asked too early is not asked again.
  let gone = false;
  onScopeDispose(() => (gone = true));

  watch(
    () => floor.value?.outside,
    () => (saved.value = undefined),
  );

  const outside = computed(() => saved.value ?? floor.value?.outside ?? false);

  const markOutside = async (wanted: boolean) => {
    saving.value = true;
    try {
      const answer = await markPlaceOnceLoaded(
        hass,
        "floor",
        floorId,
        wanted,
        () => gone,
      );
      if (!answer) {
        return;
      }

      saved.value =
        answer.floors.find((one) => one.id === floorId)?.outside ?? wanted;
    } finally {
      saving.value = false;
    }
  };

  provide(FLOOR_OUTSIDE, { outside, saving, markOutside });
};

/** For the switch: the mark of the floor page it is on. */
export const useFloorOutside = (): FloorOutside => {
  const held = inject(FLOOR_OUTSIDE);
  if (!held) {
    throw new Error("The Outside switch needs the floor page around it");
  }
  return held;
};
