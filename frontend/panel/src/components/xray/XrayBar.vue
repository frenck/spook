<script setup lang="ts">
/**
 * The lenses and the views, together. Over the picture, the lenses go in
 * the middle and the views on the right, clear of where you are on the
 * left. Over a list, they follow each other, and the lenses scroll on a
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
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();
</script>

<template>
  <div
    v-if="floating"
    class="pointer-events-none grid grid-cols-[1fr_auto_1fr] items-start gap-3"
  >
    <XrayLenses
      :lens="lens"
      class="xray-float pointer-events-auto col-start-2"
    />
    <XrayViews
      :view="view"
      class="xray-float pointer-events-auto justify-self-end"
      @choose="emit('choose', $event)"
    />
  </div>
  <div v-else class="flex min-w-0 flex-wrap items-center gap-2">
    <XrayLenses :lens="lens" class="max-w-full overflow-x-auto" />
    <XrayViews
      :view="view"
      class="sm:ms-auto"
      @choose="emit('choose', $event)"
    />
  </div>
</template>
