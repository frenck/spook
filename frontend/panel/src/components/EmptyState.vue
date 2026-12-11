<script setup lang="ts">
/**
 * Nothing to show: the ghost says so, big, with his face. An empty page is
 * drawn, not typed.
 */
import { useHass } from "../hass";
import SpookGhost from "./SpookGhost.vue";

defineProps<{
  /** One of the faces in spook.css, like `asleep` or `shrug`. */
  mood: string;
  title: string;
  text: string;
}>();

const hass = useHass();
</script>

<template>
  <div class="flex flex-col items-center px-6 py-10 text-center" data-empty>
    <SpookGhost :mood="mood" :size="112" :light="!hass.themes.darkMode" />
    <h2
      class="mt-3 font-display text-xl font-semibold text-highlighted"
      data-empty-title
    >
      {{ title }}
    </h2>
    <p class="mt-1 max-w-sm text-sm text-muted">{{ text }}</p>
  </div>
</template>
