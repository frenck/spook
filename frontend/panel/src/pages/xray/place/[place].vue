<script setup lang="ts">
/**
 * One automation or script in X-ray: what it reaches. Keyed by the place,
 * so a script it calls opens from the start.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import XrayPlace from "../../../components/xray/XrayPlace.vue";

const route = useRoute();
const placeId = computed(() => String(route.params.place));
</script>

<template>
  <XrayPlace :key="placeId" :place-id="placeId" />
</template>
