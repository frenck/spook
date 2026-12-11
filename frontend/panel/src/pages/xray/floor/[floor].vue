<script setup lang="ts">
/**
 * One floor. Keyed by the floor, so going to the next floor starts that
 * floor from the start.
 *
 * Through the lens in the address, when it has a page for one floor (see
 * `LENSES`). Another lens is not drawn as it: the page shows the floor
 * through `FLOOR_FALLBACK`, Rooms, and the address says so, the lens
 * corrected in place. So the tab that is lit is the lens of the picture
 * under it. Rooms has no lens in the address, here as everywhere.
 */
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import XrayEnergyFloor from "../../../components/xray/XrayEnergyFloor.vue";
import XrayFloor from "../../../components/xray/XrayFloor.vue";
import XrayProblemsFloor from "../../../components/xray/XrayProblemsFloor.vue";
import XrayRoomsFloor from "../../../components/xray/XrayRoomsFloor.vue";
import XrayUsesFloor from "../../../components/xray/XrayUsesFloor.vue";
import { floorLens, lensQuery } from "../../../composables/xray-lens";

const route = useRoute();
const router = useRouter();
const floorId = computed(() => String(route.params.floor));
const lens = computed(() => floorLens(route.query.lens));

// The asked lens, not the shown one: asking another lens without a floor
// page leaves the shown one as it is, and still wants the address put right.
watch(
  () => route.query.lens,
  (asked) => {
    const shown = lensQuery(route.query, lens.value);
    if (asked !== shown.lens) {
      void router.replace({ query: shown });
    }
  },
  { immediate: true },
);
</script>

<template>
  <XrayRoomsFloor v-if="lens === 'rooms'" :key="floorId" :floor-id="floorId" />
  <XrayFloor
    v-else-if="lens === 'connections'"
    :key="floorId"
    :floor-id="floorId"
  />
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
  <XrayProblemsFloor
    v-else-if="lens === 'problems'"
    :key="floorId"
    :floor-id="floorId"
  />
</template>
