<script setup lang="ts">
/**
 * The things of a room, or of No room yet, in the Who uses it lens: an
 * icon each. Used by a lot is tinted, with how many places use it on its
 * corner. Used by something is plain. Found nowhere is a quiet dashed
 * outline: a fact of what I can read, never a warning.
 *
 * As tall as `xray-uses-layout.ts` says: the same sizes and gaps.
 */
import type { DrawnDevice } from "../../xray";
import type { UsesHome } from "../../xray-uses";
import { CHIP_GAP_X, CHIP_GAP_Y } from "../../xray-uses-layout";

defineProps<{
  devices: readonly DrawnDevice[];
  reading: UsesHome;
}>();
</script>

<template>
  <span
    class="flex flex-wrap"
    :style="{ columnGap: `${CHIP_GAP_X}px`, rowGap: `${CHIP_GAP_Y}px` }"
    aria-hidden="true"
  >
    <span
      v-for="device in devices"
      :key="device.id"
      class="xray-uses-chip"
      :data-use="reading.marks.get(device.id)"
      :data-xray-uses-thing="device.id"
    >
      <UIcon :name="reading.things.get(device.id)!.icon" class="size-3.5" />
      <span
        v-if="reading.marks.get(device.id) === 'lots'"
        class="xray-uses-badge"
        data-xray-uses-count
      >
        {{ reading.things.get(device.id)!.places }}
      </span>
    </span>
  </span>
</template>
