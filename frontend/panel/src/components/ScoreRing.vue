<script setup lang="ts">
/**
 * A ring that fills to a score out of 100, with something in its middle,
 * like the ghost on Overview. Without a score, only the track shows. The
 * ring is a picture of a number the page says in words, so it stays out of
 * what a screen reader reads.
 */
import { computed } from "vue";

const props = defineProps<{
  /** From 0 to 100, or null when there is no score to show. */
  score: number | null;
  /** Its width and height, in pixels. */
  size: number;
}>();

// The arc is drawn on a circle with a length of 100: the score is the dash.
// At 0 its ends are cut square: round ones would still paint a dot.
const arc = computed(() => Math.min(Math.max(props.score ?? 0, 0), 100));
</script>

<template>
  <span
    class="score-ring relative grid shrink-0 place-items-center"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :data-score="score ?? undefined"
  >
    <svg
      viewBox="0 0 100 100"
      class="absolute inset-0 size-full -rotate-90"
      aria-hidden="true"
    >
      <circle class="score-ring-track" cx="50" cy="50" r="46" fill="none" />
      <circle
        v-if="score !== null"
        class="score-ring-arc"
        cx="50"
        cy="50"
        r="46"
        fill="none"
        pathLength="100"
        :stroke-dasharray="`${arc} 100`"
        :stroke-linecap="arc > 0 ? 'round' : 'butt'"
        data-score-arc
      />
    </svg>
    <slot />
  </span>
</template>
