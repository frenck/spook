/**
 * Back from X-ray, the row of the repair it was opened from comes into
 * view, so nobody looks for it again. Also when the address comes back to
 * it on a page that stayed open, like Back and Forward.
 */
import { onMounted, watch, type Ref } from "vue";

export const useIntoViewWhenCameBack = (
  row: Readonly<Ref<HTMLElement | null>>,
  cameBack: () => boolean | undefined,
) => {
  const intoView = () => {
    if (cameBack()) {
      row.value?.scrollIntoView({ block: "center" });
    }
  };
  onMounted(intoView);
  watch(cameBack, intoView, { flush: "post" });
};
