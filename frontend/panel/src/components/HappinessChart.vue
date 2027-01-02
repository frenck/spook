<script setup lang="ts">
/**
 * Spook's happiness over time: a step line, as the number holds until the
 * next move. The moods start at the dashed lines, and every move is a dot.
 *
 * Drawn by hand in SVG, so the panel needs no chart library for one line.
 */
import type { HappinessMove } from "@spook/shared/websocket/happiness-list-moves";
import { computed, onMounted, onScopeDispose, ref } from "vue";
import { chartFloor, chartPoints, stepPaths } from "../timeline";

const props = defineProps<{
  moves: HappinessMove[];
  now: Date;
  language: string;
  /** The person's time zone and 12 or 24 hours, from `timeOptionsOf`. */
  timeOptions: Intl.DateTimeFormatOptions;
  /** What a screen reader hears for the whole chart. */
  label: string;
}>();

// The box the chart is drawn in. Its width follows the card, one unit a
// pixel, so the text stays as large on a phone as on a wall.
const HEIGHT = 180;
const LEFT = 28;
const RIGHT = 8;
const BOTTOM = 22;
const TOP = 8;
const PLOT_HEIGHT = HEIGHT - BOTTOM - TOP;

const svg = ref<SVGSVGElement>();
const width = ref(640);
const plotWidth = computed(() => width.value - LEFT - RIGHT);

let observer: ResizeObserver | undefined;
onMounted(() => {
  // Not in every test environment.
  if (!svg.value || typeof ResizeObserver === "undefined") {
    return;
  }
  observer = new ResizeObserver(([entry]) => {
    if (entry && entry.contentRect.width > 0) {
      width.value = Math.round(entry.contentRect.width);
    }
  });
  observer.observe(svg.value);
});
onScopeDispose(() => observer?.disconnect());

// Where each mood starts, from the model's table on the docs page.
const MOOD_LINES = [95, 85, 75, 60];

const points = computed(() => chartPoints(props.moves, props.now));
const floor = computed(() => chartFloor(points.value));
const paths = computed(() =>
  stepPaths(points.value, plotWidth.value, PLOT_HEIGHT, floor.value),
);

const y = (number: number) =>
  TOP +
  PLOT_HEIGHT -
  ((number - floor.value) / (100 - floor.value)) * PLOT_HEIGHT;

const lines = computed(() =>
  [100, ...MOOD_LINES, floor.value]
    .filter(
      (number, index, all) =>
        number >= floor.value && all.indexOf(number) === index,
    )
    .map((number) => ({ number, y: y(number) })),
);

const dots = computed(() => {
  const all = points.value;
  if (all.length === 0) {
    return [];
  }
  const first = all[0]!.at;
  const span = Math.max(1, all[all.length - 1]!.at - first);
  // The last point is "now", not a move: no dot.
  return props.moves
    .filter((move) => move.number !== null)
    .map((move) => ({
      key: move.at,
      x:
        LEFT + ((new Date(move.at).getTime() - first) / span) * plotWidth.value,
      y: y(move.number!),
    }));
});

// A chart of one day says the times: twice the same date says nothing.
// The day is the one in the person's time zone, like the times.
const sameDay = computed(() => {
  const first = points.value[0];
  if (first === undefined) {
    return false;
  }
  const day = new Intl.DateTimeFormat(props.language, {
    dateStyle: "short",
    timeZone: props.timeOptions.timeZone,
  });
  return day.format(first.at) === day.format(props.now);
});
const dateFormat = computed(
  () =>
    new Intl.DateTimeFormat(props.language, {
      ...props.timeOptions,
      ...(sameDay.value ? { timeStyle: "short" } : { dateStyle: "medium" }),
    }),
);
const firstDate = computed(() => {
  const first = points.value[0];
  return first ? dateFormat.value.format(first.at) : "";
});
const lastDate = computed(() => dateFormat.value.format(props.now));
</script>

<template>
  <svg
    :viewBox="`0 0 ${width} ${HEIGHT}`"
    ref="svg"
    direction="ltr"
    class="block h-auto w-full"
    role="img"
    :aria-label="label"
    data-chart
  >
    <g class="text-muted">
      <template v-for="line in lines" :key="line.number">
        <line
          :x1="LEFT"
          :x2="width - RIGHT"
          :y1="line.y"
          :y2="line.y"
          stroke="currentColor"
          stroke-opacity="0.25"
          :stroke-dasharray="
            line.number === 100 || line.number === floor ? undefined : '3 4'
          "
        />
        <text
          :x="LEFT - 6"
          :y="line.y + 3.5"
          text-anchor="end"
          class="fill-current text-xs tabular-nums"
        >
          {{ line.number }}
        </text>
      </template>
      <text
        :x="LEFT"
        :y="HEIGHT - 4"
        class="fill-current text-xs tabular-nums"
        data-chart-from
      >
        {{ `\u2068${firstDate}\u2069` }}
      </text>
      <text
        :x="width - RIGHT"
        :y="HEIGHT - 4"
        text-anchor="end"
        class="fill-current text-xs tabular-nums"
        data-chart-to
      >
        {{ `\u2068${lastDate}\u2069` }}
      </text>
    </g>
    <g :transform="`translate(${LEFT} ${TOP})`" class="text-primary">
      <path
        v-for="(path, index) in paths"
        :key="index"
        :d="path"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linejoin="round"
        data-chart-line
      />
    </g>
    <g class="text-primary">
      <circle
        v-for="dot in dots"
        :key="dot.key"
        :cx="dot.x"
        :cy="dot.y"
        r="3"
        class="fill-current"
      />
    </g>
  </svg>
</template>
