<script setup lang="ts">
/**
 * Leads to Home Assistant's own Repairs, where fixing happens. Home
 * Assistant's Repairs has no address for one issue: back from there comes
 * here, rather than to Settings.
 */
import { navigateInHomeAssistant } from "../hass";

defineProps<{
  label: string;
  /** Only for a finding that needs somebody soon. */
  urgent?: boolean;
}>();

const REPAIRS_PATH = "/config/repairs?historyBack=1";

const openRepairs = (event: MouseEvent) => {
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(REPAIRS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <UButton
    :href="REPAIRS_PATH"
    external
    size="xs"
    variant="soft"
    :color="urgent ? 'error' : 'neutral'"
    data-fix
    @click="openRepairs"
  >
    {{ label }}
  </UButton>
</template>
