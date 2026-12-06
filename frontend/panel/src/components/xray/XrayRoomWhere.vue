<script setup lang="ts">
/**
 * Where you are, inside a room: the whole home, its floor, the room. The
 * way back keeps the lens and the view it came from.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { keptQuery } from "../../composables/xray-lens";
import XrayCrumb from "./XrayCrumb.vue";

defineProps<{
  area: { name: string };
  floor: string | undefined;
}>();
const route = useRoute();

const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
</script>

<template>
  <XrayCrumb
    class="min-h-11 px-3.5 py-1.5 max-sm:py-0"
    :home="wholeHome"
    :steps="[
      ...(floor ? [{ name: floor, hide: 'sm' as const }] : []),
      { name: area.name },
    ]"
  />
</template>
