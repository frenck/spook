<script setup lang="ts">
/**
 * One entity in X-ray: its device's walk home, with the entity picked out.
 * Keyed by the entity, so another one follows from the start.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import XrayFocus from "../../../components/xray/XrayFocus.vue";

const route = useRoute();
const entityId = computed(() => String(route.params.entity));
</script>

<template>
  <XrayFocus :key="entityId" :on="{ entity_id: entityId }" />
</template>
