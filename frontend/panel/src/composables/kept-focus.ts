/**
 * Focus that was inside a thing that went moves on to the nearest thing
 * that stays, and only then: a focus anywhere else, the page included, is
 * never touched.
 *
 * Before the component draws again, what has the focus inside `within` is
 * noted. After, when that element is gone, `nearest` says where the focus
 * goes. It gets the element that went, still whole: what it was part of
 * can be read from it.
 *
 * It hears only the component that calls it draw again, not a child that
 * draws on its own: what it keeps the focus of belongs in that
 * component's own template.
 *
 * Only a focus that is lost moves: one a child component kept itself, on
 * something inside `within`, is left where it is.
 */
import { onBeforeUpdate, onUpdated, type Ref } from "vue";

/** What takes the focus: an element of the page, or one of a drawing. */
type Focusable = HTMLElement | SVGElement;

export const useKeptFocus = (
  within: Readonly<Ref<HTMLElement | null>>,
  nearest: (gone: Focusable) => Focusable | null | undefined,
): void => {
  let held: Focusable | null = null;

  onBeforeUpdate(() => {
    const active = document.activeElement;
    held =
      (active instanceof HTMLElement || active instanceof SVGElement) &&
      within.value?.contains(active)
        ? active
        : null;
  });

  onUpdated(() => {
    const gone = held;
    held = null;
    if (gone === null || gone.isConnected) {
      return;
    }

    // A part inside draws first, and may have kept the focus itself: then
    // it is where that part put it, and stays there.
    if (within.value?.contains(document.activeElement)) {
      return;
    }

    nearest(gone)?.focus();
  });
};
