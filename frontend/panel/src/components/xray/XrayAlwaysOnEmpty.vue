<script setup lang="ts">
/**
 * Always on without a number anywhere: the energy settings are not set up,
 * with the way to Home Assistant's own, or the recorder cannot answer
 * right now, with the way to ask again.
 */
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import SpookGhost from "../SpookGhost.vue";

defineProps<{ kind: "no_settings" | "no_statistics" }>();
const emit = defineEmits<{ tryAgain: [] }>();

const t = useStrings();
const hass = useHass();

// Where the energy settings are, in Home Assistant.
const ENERGY_PATH = "/config/energy";

const openEnergy = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(ENERGY_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <div
    class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
    :data-xray-always-on-empty="kind"
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
    <h2 class="font-display text-lg font-bold text-highlighted">
      {{ t(`xray.energy.always_on.${kind}.title`) }}
    </h2>
    <p class="text-sm text-muted">
      {{ t(`xray.energy.always_on.${kind}.text`) }}
    </p>
    <UButton
      v-if="kind === 'no_settings'"
      :href="ENERGY_PATH"
      external
      icon="i-mdi-open-in-new"
      class="mt-2"
      :label="t('xray.energy.side.set_up')"
      data-xray-energy-set-up
      @click="openEnergy"
    />
    <UButton
      v-else
      color="neutral"
      variant="outline"
      icon="i-mdi-refresh"
      class="mt-2"
      data-xray-retry
      @click="emit('tryAgain')"
    >
      {{ t("xray.try_again") }}
    </UButton>
  </div>
</template>
