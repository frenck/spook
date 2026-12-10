<script setup lang="ts">
/**
 * An icon X-ray draws: one of the panel's own, like `i-mdi-lan`, or one
 * somebody gave an area or a floor in Home Assistant, like `mdi:sofa` or
 * `spook:ghost`. That one is drawn the way Home Assistant draws it, and
 * what Home Assistant cannot draw gets its icon for an area instead.
 */
import { AREA_ICON_FALLBACK } from "../../area-icons";
import HomeAssistantIcon from "../HomeAssistantIcon.vue";

defineProps<{
  /** Like `i-mdi-lan`, or `mdi:sofa`. */
  name: string;
}>();
</script>

<template>
  <!-- Home Assistant's are a set and a name; the panel's own have no colon. -->
  <HomeAssistantIcon
    v-if="name.includes(':')"
    :icon="name"
    :fallback="AREA_ICON_FALLBACK"
  />
  <UIcon v-else :name="name" />
</template>
