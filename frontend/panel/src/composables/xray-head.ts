/**
 * The header on the card of one room: its name, and what goes with it. It
 * wraps, never cut off. The layout keeps room for one row, so the page
 * measures how much more the header takes, and moves what is under it down
 * by that.
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

/** The height of one line of an element's words, or 0 when it is unknown. */
export const lineOf = (element: HTMLElement | null | undefined): number => {
  if (!element) {
    return 0;
  }

  const line = parseFloat(getComputedStyle(element).lineHeight);
  return Number.isNaN(line) ? 0 : line;
};

/**
 * How much taller the header is drawn than one row. `oneRow` says how tall
 * one row is on this page. Only a change is handed on: moving what is under
 * the header never changes its width, so it is measured once per change.
 */
export const useHeadGrows = (
  head: Readonly<Ref<HTMLElement | null>>,
  oneRow: () => number,
): Ref<number> => {
  const grows = ref(0);

  let observer: ResizeObserver | undefined;
  onMounted(() => {
    if (!head.value || typeof ResizeObserver === "undefined") {
      return;
    }

    observer = new ResizeObserver(() => {
      if (!head.value) {
        return;
      }
      const measured = Math.max(0, head.value.offsetHeight - oneRow());
      if (measured !== grows.value) {
        grows.value = measured;
      }
    });
    observer.observe(head.value);
  });
  onBeforeUnmount(() => observer?.disconnect());

  return grows;
};
