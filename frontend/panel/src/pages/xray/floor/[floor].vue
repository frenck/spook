<script setup lang="ts">
/**
 * One floor. Keyed by the floor, so going to the next floor starts that
 * floor from the start.
 *
 * Through the lens in the address, when it has a page for one floor (see
 * `LENSES`). Another lens is not drawn as it: the page shows the floor
 * through `FLOOR_FALLBACK`, and the address says so, the lens corrected in
 * place. So the tab that is lit is the lens of the picture under it.
 */
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import XrayEnergyFloor from "../../../components/xray/XrayEnergyFloor.vue";
import XrayFloor from "../../../components/xray/XrayFloor.vue";
import XrayUsesFloor from "../../../components/xray/XrayUsesFloor.vue";
import { floorLens } from "../../../composables/xray-lens";

const route = useRoute();
const router = useRouter();
const floorId = computed(() => String(route.params.floor));
const lens = computed(() => floorLens(route.query.lens));

// The asked lens, not the shown one: asking another lens without a floor
// page leaves the shown one as it is, and still wants the address put right.
watch(
  () => route.query.lens,
  (asked) => {
    if (asked !== lens.value) {
      void router.replace({ query: { ...route.query, lens: lens.value } });
    }
  },
  { immediate: true },
);
</script>

<template>
  <XrayFloor v-if="lens === 'connections'" :key="floorId" :floor-id="floorId" />
  <XrayEnergyFloor
    v-else-if="lens === 'energy'"
    :key="floorId"
    :floor-id="floorId"
  />
  <XrayUsesFloor
    v-else-if="lens === 'who_uses'"
    :key="floorId"
    :floor-id="floorId"
  />
</template>
