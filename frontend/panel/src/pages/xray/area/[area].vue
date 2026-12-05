<script setup lang="ts">
/**
 * Inside an area. Keyed by the area, so stepping through a door into the
 * next room follows that room from the start.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import XrayRoom from "../../../components/xray/XrayRoom.vue";

const route = useRoute();
const areaId = computed(() => String(route.params.area));
</script>

<template>
  <XrayRoom :key="areaId" :area-id="areaId" />
</template>
