<script setup lang="ts">
/**
 * Inside an area. Keyed by the area, so stepping through a door into the
 * next room follows that room from the start.
 *
 * Through the lens in the address, when it has a page for one room (see
 * `LENSES`). Another lens shows the room as it is.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import XrayEnergyRoom from "../../../components/xray/XrayEnergyRoom.vue";
import XrayFloor from "../../../components/xray/XrayFloor.vue";
import XrayRoom from "../../../components/xray/XrayRoom.vue";
import { useXrayRoomLens } from "../../../composables/xray-lens";

const route = useRoute();
const areaId = computed(() => String(route.params.area));
const lens = useXrayRoomLens();
</script>

<template>
  <XrayEnergyRoom v-if="lens === 'energy'" :key="areaId" :area-id="areaId" />
  <XrayFloor
    v-else-if="lens === 'connections'"
    :key="`connections:${areaId}`"
    :area-id="areaId"
  />
  <XrayRoom
    v-else-if="lens === 'problems'"
    :key="`problems:${areaId}`"
    :area-id="areaId"
    lens="problems"
  />
  <XrayRoom
    v-else-if="lens === 'who_uses'"
    :key="`who_uses:${areaId}`"
    :area-id="areaId"
    lens="who_uses"
  />
  <XrayRoom v-else :key="areaId" :area-id="areaId" />
</template>
