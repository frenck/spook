/**
 * The room a picture with `readable` gets on its page: the height of its
 * pane, less the frame under it (the legend, the zoom, More below), and
 * opening under what floats over its top, as tall as that is drawn. On a
 * narrow screen what floats stacks, and the picture opens lower.
 *
 * What floats over the top is marked with `data-xray-over`, inside the
 * pane. Nothing of the frame lies on a room.
 */
import {
  computed,
  onBeforeUnmount,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from "vue";

/** Some air between what floats over the picture and the first room. */
const UNDER_THE_TOP = 14;

/** What floats over the top of the picture. */
const OVER = "[data-xray-over]";

/**
 * The least room a picture gets, like the canvas of the room picture
 * (`min-h-90`). On a short phone, like one on its side, the pane grows
 * past 85% of the screen to keep it: its height is a minimum, not fixed.
 */
const LEAST_ROOM = 360;

export const useReadablePane = (
  pane: Readonly<Ref<HTMLElement | null>>,
  frame: Readonly<Ref<HTMLElement | null>>,
  /** The smallest text in the picture, so it reads at 12 on the screen. */
  smallestText: number,
): ComputedRef<{
  top: number;
  room: number;
  width: number;
  smallestText: number;
}> => {
  const room = ref(0);
  const width = ref(0);
  const top = ref(150);

  const measure = () => {
    const box = pane.value;
    if (!box) {
      return;
    }

    // Below lg the pane is at least 85% of the screen and as tall as what
    // is in it: its own picture would hold it at the height of a taller
    // screen. That least height is the room there, the pane's own height
    // from lg, where the page sets it.
    const least = Number.parseFloat(getComputedStyle(box).minHeight);
    const height = least > 0 ? least : box.clientHeight;

    width.value = box.clientWidth;
    room.value = Math.max(
      LEAST_ROOM,
      height - (frame.value?.offsetHeight ?? 0),
    );

    const paneTop = box.getBoundingClientRect().top;
    const lowest = Math.max(
      0,
      ...[...box.querySelectorAll<HTMLElement>(OVER)].map(
        (element) => element.getBoundingClientRect().bottom - paneTop,
      ),
    );
    if (lowest > 0) {
      top.value = Math.round(lowest + UNDER_THE_TOP);
    }
  };

  // A smaller screen does not resize a pane its picture holds up.
  window.addEventListener("resize", measure);

  let sizing: ResizeObserver | undefined;
  watch(
    pane,
    (element) => {
      sizing?.disconnect();
      if (!element || typeof ResizeObserver === "undefined") {
        return;
      }

      sizing = new ResizeObserver(measure);
      sizing.observe(element);
      if (frame.value) {
        sizing.observe(frame.value);
      }
      for (const floating of element.querySelectorAll<HTMLElement>(OVER)) {
        sizing.observe(floating);
      }
      measure();
    },
    { flush: "post" },
  );
  onBeforeUnmount(() => {
    sizing?.disconnect();
    window.removeEventListener("resize", measure);
  });

  return computed(() => ({
    top: top.value,
    room: room.value,
    width: width.value,
    smallestText,
  }));
};
