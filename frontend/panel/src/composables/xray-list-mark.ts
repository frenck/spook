import { computed, watch, type ComputedRef, type Ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { Home } from "../xray";
import { isListMark, type ListMark } from "../xray-list";

/**
 * What the list shows only, from a count of the side, by `mark` in the
 * address: for this visit, never as the remembered view. A mark the list
 * does not know, or one nothing has any more, reads as none and leaves the
 * address, so a reload or a shared link does not carry it along.
 */
export const useListMark = (
  home: Ref<Home | undefined>,
): ComputedRef<ListMark | undefined> => {
  const route = useRoute();
  const router = useRouter();

  const mark = computed(() => {
    const asked = route.query.mark;
    return isListMark(asked) && (home.value?.off ?? 0) > 0 ? asked : undefined;
  });

  watch(
    [() => route.query.mark, home],
    () => {
      if (route.query.mark === undefined || !home.value || mark.value) {
        return;
      }

      const query = Object.fromEntries(
        Object.entries(route.query).filter(([key]) => key !== "mark"),
      );
      void router.replace({ query });
    },
    { immediate: true },
  );

  return mark;
};
