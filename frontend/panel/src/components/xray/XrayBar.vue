<script setup lang="ts">
/**
 * The lenses and the views, together. Over the picture, the lenses go in
 * the middle and the views on the right. Narrower, the views go first and
 * the lenses on a row of their own under them. Over a list, they follow
 * each other, and the lenses scroll on a phone when they do not fit.
 *
 * With where you are in it, over the picture, it is measured: where you
 * are can be any length. One row while it all fits: the lenses in the
 * middle, or right after where you are when the middle is too far. Then
 * where you are gets a row of its own, whole, the lenses and views under
 * it. Narrower, the lenses get a row of their own too, whole, the way
 * they had before.
 */
import { onBeforeUnmount, ref, watch } from "vue";
import type { XrayLens } from "../../composables/xray-lens";
import type { XrayView } from "../../composables/xray-view";
import { type BarLayout, barLayout } from "../../xray-bar";
import XrayLenses from "./XrayLenses.vue";
import XrayViews from "./XrayViews.vue";

defineProps<{
  lens: XrayLens;
  view: XrayView;
  /** Over the picture: floating, out of the way of the rest. */
  floating?: boolean;
  /** Where the other lenses go, for a page only one lens has. */
  away?: string;
  /** On a floor: the lenses with a page for one stay on it. */
  floor?: boolean;
  /** Inside a room: only the lenses that have a page for one. */
  room?: boolean;
  /** On an automation or script: only the lenses that have a page for one. */
  place?: boolean;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();
defineSlots<{ crumb?: () => unknown }>();

/** Between where you are, the lenses and the views: `gap-x-3`. */
const GAP = 12;

/** Each way to share the top of the picture, in grid areas. */
const LAYOUTS: Record<BarLayout, string> = {
  row: "grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] [grid-template-areas:'crumb_lenses_views']",
  row_packed:
    "grid-cols-[auto_auto_minmax(0,1fr)] [grid-template-areas:'crumb_lenses_views']",
  stacked:
    "grid-cols-[minmax(0,1fr)_auto] [grid-template-areas:'crumb_crumb'_'lenses_views']",
  lenses_alone:
    "grid-cols-[minmax(0,1fr)_auto] [grid-template-areas:'crumb_views'_'lenses_lenses']",
  each_alone:
    "grid-cols-[minmax(0,1fr)] [grid-template-areas:'crumb'_'views'_'lenses']",
};

const root = ref<HTMLElement>();
const oneLine = ref<HTMLElement>();
const lenses = ref<InstanceType<typeof XrayLenses>>();
const views = ref<InstanceType<typeof XrayViews>>();
/** Until measured, one row: the way the bar was before. */
const layout = ref<BarLayout>("row");

const measure = () => {
  const lensesBox = lenses.value?.$el as HTMLElement | undefined;
  const viewsBox = views.value?.$el as HTMLElement | undefined;
  if (!root.value || !oneLine.value || !lensesBox || !viewsBox) {
    return;
  }

  layout.value = barLayout({
    bar: root.value.clientWidth,
    crumb: oneLine.value.offsetWidth,
    // All of the lenses, also where a narrow row lets them scroll.
    lenses:
      lensesBox.scrollWidth + lensesBox.offsetWidth - lensesBox.clientWidth,
    views: viewsBox.offsetWidth,
    gap: GAP,
  });
};

let sizing: ResizeObserver | undefined;
watch(
  root,
  (element) => {
    sizing?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }

    sizing = new ResizeObserver(measure);
    for (const box of [
      element,
      oneLine.value,
      lenses.value?.$el as HTMLElement | undefined,
    ]) {
      if (box) {
        sizing.observe(box);
      }
    }
    measure();
  },
  { flush: "post" },
);
onBeforeUnmount(() => sizing?.disconnect());
</script>

<template>
  <!-- Over the picture, a drag or a wheel here is not one of the picture. -->
  <div
    v-if="floating && $slots.crumb"
    ref="root"
    class="pointer-events-none relative grid items-start gap-x-3 gap-y-2"
    :class="LAYOUTS[layout]"
    :data-xray-bar="layout"
    @pointerdown.stop
    @wheel.stop
  >
    <!-- Where you are on one line, only to measure: never seen, never read. -->
    <div
      ref="oneLine"
      class="invisible absolute top-0 left-0 w-max"
      aria-hidden="true"
      inert
    >
      <slot name="crumb" />
    </div>
    <div class="max-w-full min-w-0 justify-self-start [grid-area:crumb]">
      <slot name="crumb" />
    </div>
    <XrayLenses
      ref="lenses"
      :lens="lens"
      :away="away"
      :floor="floor"
      :room="room"
      :place="place"
      class="xray-float pointer-events-auto max-w-full overflow-x-auto [grid-area:lenses]"
      :class="{ 'justify-self-start': layout !== 'row' }"
    />
    <XrayViews
      ref="views"
      :view="view"
      class="xray-float pointer-events-auto justify-self-end [grid-area:views]"
      @choose="emit('choose', $event)"
    />
  </div>
  <div
    v-else-if="floating"
    class="pointer-events-none flex flex-col items-end gap-2 md:grid md:grid-cols-[1fr_auto_1fr] md:items-start md:gap-3"
    @pointerdown.stop
    @wheel.stop
  >
    <XrayLenses
      :lens="lens"
      :away="away"
      :floor="floor"
      :room="room"
      :place="place"
      class="xray-float pointer-events-auto max-w-full self-start overflow-x-auto md:col-start-2 md:self-auto"
    />
    <XrayViews
      :view="view"
      class="xray-float pointer-events-auto order-first md:order-none md:justify-self-end"
      @choose="emit('choose', $event)"
    />
  </div>
  <div v-else class="flex min-w-0 flex-wrap items-center gap-2">
    <XrayLenses
      :lens="lens"
      :away="away"
      :floor="floor"
      :room="room"
      :place="place"
      class="max-w-full overflow-x-auto"
    />
    <XrayViews
      :view="view"
      class="sm:ms-auto"
      @choose="emit('choose', $event)"
    />
  </div>
</template>
