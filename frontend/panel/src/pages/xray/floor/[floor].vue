<script setup lang="ts">
/**
 * One floor, through the Connections lens. Keyed by the floor, so going to
 * the next floor starts that floor from the start.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import XrayFloor from "../../../components/xray/XrayFloor.vue";

const route = useRoute();
const floorId = computed(() => String(route.params.floor));
</script>

<template>
  <XrayFloor :key="floorId" :floor-id="floorId" />
</template>
