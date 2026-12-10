<script setup lang="ts">
/**
 * Where you are, inside a room: the whole home, its floor, the room. The
 * way back keeps the lens and the view it came from, and the floor leads
 * to that floor for a lens with a page for one.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { floorTo, keptQuery, type XrayLens } from "../../composables/xray-lens";
import XrayCrumb, { type XrayCrumbStep } from "./XrayCrumb.vue";

/** The floor a room is on, by its ID and its name. */
export interface XrayRoomFloor {
  id: string;
  name: string;
}

const props = defineProps<{
  area: { name: string };
  floor: XrayRoomFloor | undefined;
  /** The lens the room is shown through. */
  lens: XrayLens;
}>();
const route = useRoute();

const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

const steps = computed((): XrayCrumbStep[] => [
  ...(props.floor
    ? [
        {
          name: props.floor.name,
          to: floorTo(props.floor, props.lens, route.query),
          hide: "sm" as const,
        },
      ]
    : []),
  { name: props.area.name },
]);
</script>

<template>
  <XrayCrumb
    class="min-h-11 px-3.5 py-1.5 max-sm:py-0"
    :home="wholeHome"
    :steps="steps"
  />
</template>
