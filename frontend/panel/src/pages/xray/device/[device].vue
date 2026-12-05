<script setup lang="ts">
/**
 * One device in X-ray: its walk home. Keyed by the device, so a step along
 * the walk follows the next device from the start.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import XrayFocus from "../../../components/xray/XrayFocus.vue";

const route = useRoute();
const deviceId = computed(() => String(route.params.device));
</script>

<template>
  <XrayFocus :key="deviceId" :on="{ device_id: deviceId }" />
</template>
