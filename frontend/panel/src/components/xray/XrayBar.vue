<script setup lang="ts">
/**
 * The lenses and the views, together. Over the picture, the lenses go in
 * the middle and the views on the right, clear of where you are on the
 * left. Narrower, the lenses would cover where you are: the views go next
 * to it, and the lenses on a row of their own under them. Over a list, they follow each other, and the lenses scroll on a
 * phone when they do not fit.
 */
import type { XrayLens } from "../../composables/xray-lens";
import type { XrayView } from "../../composables/xray-view";
import XrayLenses from "./XrayLenses.vue";
import XrayViews from "./XrayViews.vue";

defineProps<{
  lens: XrayLens;
  view: XrayView;
  /** Over the picture: floating, out of the way of the rest. */
  floating?: boolean;
  /** Where the other lenses go, for a page only one lens has. */
  away?: string;
  /** Inside a room: only the lenses that have a page for one. */
  room?: boolean;
  /** On an automation or script: only the lenses that have a page for one. */
  place?: boolean;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();
</script>

<template>
  <div
    v-if="floating"
    class="pointer-events-none flex flex-col items-end gap-2 md:grid md:grid-cols-[1fr_auto_1fr] md:items-start md:gap-3"
  >
    <XrayLenses
      :lens="lens"
      :away="away"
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
