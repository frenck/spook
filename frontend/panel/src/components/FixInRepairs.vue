<script setup lang="ts">
/**
 * Fixes one finding: Home Assistant's own dialog for it, on top of the
 * panel. Its Repairs page when that does not open.
 */
import { ref } from "vue";
import { useHass } from "../hass";
import {
  followRepair,
  REPAIRS_PATH,
  type RepairId,
} from "../home-assistant-repairs";

const props = defineProps<{
  repair: RepairId;
  label: string;
  /** Only for a finding that needs somebody soon. */
  urgent?: boolean;
}>();

const hass = useHass();

// The dialog is there at once, but for a first time on a slow line. Only
// then the button says it is busy, so it does not flicker.
const SLOW_AFTER_IN_MS = 300;

const slow = ref(false);
const open = async (event: MouseEvent) => {
  const timer = setTimeout(() => (slow.value = true), SLOW_AFTER_IN_MS);
  try {
    await followRepair(event, hass.value, props.repair);
  } finally {
    clearTimeout(timer);
    slow.value = false;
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
    :icon="slow ? 'i-mdi-loading' : undefined"
    :ui="{ leadingIcon: 'animate-spin' }"
    :aria-busy="slow || undefined"
    data-fix
    @click="open"
  >
    {{ label }}
  </UButton>
</template>
