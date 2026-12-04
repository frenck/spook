/**
 * The list of "No room yet": the devices without a room, followed live, and
 * the place of whoever works through it.
 */
import { xrayArea } from "@spook/shared/websocket/xray-area";
import { nextTick, watch, type Ref } from "vue";
import { changesNoRoom, standIn } from "../xray-no-room";
import { useXrayFollow } from "./xray-follow";

/**
 * The devices in no room yet. Asked again when a tick names no room, where
 * a device that got a room leaves, or an area a row names, or for any
 * change to a device. See `changesNoRoom`.
 */
export const useXrayNoRoom = () => {
  const { answer, problem, retrying, retry } = useXrayFollow(
    (hass) => xrayArea(hass, null),
    changesNoRoom,
  );
  return { noRoom: answer, problem, retrying, retry };
};

/** Where the place is kept while Home Assistant shows a device. */
const PLACE_KEY = "spook-xray-no-room-place";

/** Where somebody was in the list when they left for Home Assistant. */
interface Place {
  /** The row they left from. */
  device: string;
  /** The rows as they were then, to find the one after it. */
  rows: string[];
  /** How far the list was scrolled, and the window, on a phone. */
  list: number;
  window: number;
}

const keep = (place: Place) => {
  try {
    sessionStorage.setItem(PLACE_KEY, JSON.stringify(place));
  } catch {
    // Without storage, the list starts at the top. That is all.
  }
};

const take = (): Place | undefined => {
  try {
    const kept = sessionStorage.getItem(PLACE_KEY);
    sessionStorage.removeItem(PLACE_KEY);
    return kept ? (JSON.parse(kept) as Place) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Keeps the place in the list. Two moments lose it:
 *
 * - Giving a device a room opens Home Assistant, which takes the panel
 *   down. Back again, the list scrolls to where it was, and the row they
 *   left from has the focus, or, now that it has a room, the one after it.
 * - The list changes under them, like a device that got a room in another
 *   tab. A row that goes hands the focus to the one after it, and a row
 *   that moved to another group keeps it.
 *
 * Once no row is left, the focus goes to what says the list is done.
 *
 * Rows carry `data-no-room-row` with their device ID, and that heading
 * carries `data-no-room-done`.
 */
export const useKeptPlace = (
  list: Ref<HTMLElement | null>,
  rows: () => string[] | undefined,
) => {
  const rowElement = (id: string) =>
    list.value?.querySelector<HTMLElement>(
      `[data-no-room-row="${CSS.escape(id)}"]`,
    ) ?? null;

  /**
   * The row to land on, or, with no row left at all, what says the list is
   * done. `standIn` only has no row for an empty list.
   */
  const landing = (id: string | undefined): HTMLElement | null =>
    id === undefined
      ? (list.value?.querySelector<HTMLElement>("[data-no-room-done]") ?? null)
      : rowElement(id);

  const focusedRow = (): string | undefined =>
    (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(
      "[data-no-room-row]",
    )?.dataset.noRoomRow;

  /** Call right before leaving for Home Assistant from a row. */
  const leaving = (device: string) =>
    keep({
      device,
      rows: rows() ?? [],
      list: list.value?.scrollTop ?? 0,
      window: window.scrollY,
    });

  const comeBack = async (now: string[]) => {
    const place = take();
    if (!place) {
      return;
    }

    await nextTick();
    if (list.value) {
      list.value.scrollTop = place.list;
    }
    window.scrollTo({ top: place.window });

    landing(standIn(place.rows, now, place.device))?.focus({
      preventScroll: true,
    });
  };

  // What had the focus before the list changed, read before the rows go.
  let focused: { id: string; rows: string[] } | undefined;
  watch(
    rows,
    (_, before) => {
      const id = focusedRow();
      focused = id && before ? { id, rows: before } : undefined;
    },
    { flush: "pre" },
  );

  let first = true;
  watch(
    rows,
    (now) => {
      if (!now) {
        return;
      }
      if (first) {
        first = false;
        void comeBack(now);
        return;
      }

      const was = focused;
      focused = undefined;
      if (!was) {
        return;
      }

      // The row itself while it is there, else the one after it. A row
      // that stays can still get a new element, like when its group shrank
      // to one and it moved into everything else: then it gets the focus
      // back.
      const element = landing(standIn(was.rows, now, was.id));
      if (element && element !== document.activeElement) {
        element.focus({ preventScroll: true });
      }
    },
    { flush: "post", immediate: true },
  );

  return { leaving };
};
