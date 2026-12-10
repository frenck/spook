<script setup lang="ts">
/**
 * A short piece of a line of Connections, drawn the way the picture draws
 * it: as wide, the same dots, a tube cut hollow, and what its network
 * says of it at the end. For the legend and the card of a line: a swatch
 * that says what the line in the picture looks like.
 *
 * Its colour comes from where it sits, by `--xray-way-line`.
 */
import { computed, useId } from "vue";
import {
  dashOf,
  STATUS_SHAPES,
  TUBE,
  TUBE_CORE,
  widthOf,
} from "../../xray-connections-drawing";

const props = defineProps<{
  /** How strong; none for a line nothing rates. */
  strength?: string | null;
  /** The likely way, worked out rather than read. */
  probably?: boolean;
  /** A line to a hub: a tube. */
  tube?: boolean;
  /** What its network says of a line to a hub. */
  status?: string | null;
}>();

const LINE = "M2 6H24";
const maskId = `xray-line-sample-${useId()}`;
const shape = computed(() =>
  props.status ? STATUS_SHAPES[props.status] : undefined,
);
</script>

<template>
  <svg
    class="shrink-0 overflow-visible"
    width="26"
    height="12"
    aria-hidden="true"
    data-xray-line-sample
  >
    <mask
      v-if="tube"
      :id="maskId"
      maskUnits="userSpaceOnUse"
      x="-4"
      y="-4"
      width="34"
      height="20"
    >
      <rect x="-4" y="-4" width="34" height="20" fill="white" />
      <path :d="LINE" stroke="black" :stroke-width="TUBE_CORE" />
    </mask>
    <path
      class="xray-backbone"
      :d="LINE"
      :data-tube="tube || undefined"
      :data-strength="strength ?? undefined"
      :stroke-width="tube ? TUBE : widthOf(strength)"
      :stroke-dasharray="dashOf(strength, probably ?? false, tube)"
      :mask="tube ? `url(#${maskId})` : undefined"
    />
    <!-- An arrowhead at the far end, toward the hub; the rest upright. -->
    <g
      v-if="shape"
      class="xray-status"
      :data-status="status"
      :transform="`translate(${status === 'one_way' ? 20 : 13} 6)`"
    >
      <path :d="shape" />
    </g>
  </svg>
</template>
