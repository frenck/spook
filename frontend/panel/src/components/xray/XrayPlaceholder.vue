<script setup lang="ts">
/**
 * Inside a room, or the corner of things without one. Not built yet: the
 * picture links here already, so the way in stays the same once it is.
 */
import { useHass } from "../../hass";
import { useStrings } from "../../composables/strings";
import SpookGhost from "../SpookGhost.vue";

const t = useStrings();
const hass = useHass();
</script>

<template>
  <div
    class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    data-xray-placeholder
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="on-it" :size="72" />
    <p class="text-sm text-muted">{{ t("xray.placeholder.text") }}</p>
    <UButton
      to="/xray"
      icon="i-mdi-arrow-left"
      color="neutral"
      variant="outline"
      :label="t('xray.placeholder.back')"
    />
  </div>
</template>
