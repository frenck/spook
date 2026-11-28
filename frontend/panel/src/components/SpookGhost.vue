<script setup lang="ts">
/**
 * Spook himself, drawn from design/spook/spook.svg with the faces in
 * spook.css. The same drawing as on the website and in the stickers.
 */
import { computed } from "vue";
import ghost from "../../../../design/spook/spook.svg?raw";

const props = defineProps<{
  /** One of the faces in spook.css, like `happy` or `uneasy`. */
  mood: string;
  size: number;
  /** With an outline, for a light background. */
  light?: boolean;
}>();

// One drawing, its attributes set per use. It carries no ids, so it can be
// on a page as often as needed.
const svg = computed(() =>
  ghost.replace(
    "<svg ",
    `<svg data-mood="${props.mood}" width="${props.size}" height="${props.size}" ` +
      (props.light ? 'data-theme="light" ' : "") +
      (props.size < 48 ? 'data-size="small" ' : "") +
      'aria-hidden="true" ',
  ),
);
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- our own drawing, from the repository -->
  <span class="inline-flex shrink-0" v-html="svg" />
</template>
