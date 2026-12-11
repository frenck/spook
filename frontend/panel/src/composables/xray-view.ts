/**
 * Which view X-ray shows: the picture or the list.
 *
 * The address says it first, so a link opens the view it was made in. Then
 * the choice this browser made last. Then the screen: a phone gets the
 * list, where a house does not fit, and anything wider the picture.
 *
 * The choice is kept in this browser alone. Without storage, like in a
 * private window, the page still works: it forgets, that is all.
 */
import { computed, type ComputedRef } from "vue";
import { useRoute } from "vue-router";

export type XrayView = "picture" | "list";

/** Where this browser keeps the choice. */
export const VIEW_KEY = "spook-xray-view";

/** Narrower than this is a phone, the width Tailwind calls `sm`. */
export const PHONE = "(max-width: 639.98px)";

const isView = (value: unknown): value is XrayView =>
  value === "picture" || value === "list";

const remembered = (): XrayView | undefined => {
  try {
    const stored = window.localStorage.getItem(VIEW_KEY);
    return isView(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
};

const onPhone = (): boolean => {
  try {
    return window.matchMedia(PHONE).matches;
  } catch {
    return false;
  }
};

export const useXrayView = (): {
  view: ComputedRef<XrayView>;
  remember: (view: XrayView) => void;
} => {
  const route = useRoute();
  // Read once: the view does not flip under someone turning their phone.
  const fallback = remembered() ?? (onPhone() ? "list" : "picture");

  const view = computed((): XrayView => {
    const asked = route.query.view;
    return isView(asked) ? asked : fallback;
  });

  const remember = (chosen: XrayView) => {
    try {
      window.localStorage.setItem(VIEW_KEY, chosen);
    } catch {
      // Not kept, and the page works the same.
    }
  };

  return { view, remember };
};
