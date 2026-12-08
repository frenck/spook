<script setup lang="ts">
/**
 * One thing that wants a look, on a tile: its icon, its name, and why. A
 * repair of Spook's own carries Spook's ghost, one of Home Assistant's the
 * tools of its repairs page: never the color alone.
 */
import { lookIcon, type LookItem } from "../../xray-problems";

defineProps<{
  item: LookItem;
  /** The repair the page was opened from: a ring, and a pin on its corner. */
  cameFrom?: boolean;
}>();
</script>

<template>
  <span
    class="xray-look-line"
    :data-kind="item.kind"
    :data-came-from="cameFrom || undefined"
    data-xray-look-line
  >
    <span v-if="cameFrom" class="xray-came-from-pin">
      <UIcon name="i-mdi-map-marker" class="size-3" />
    </span>
    <span class="xray-look-icon">
      <UIcon :name="lookIcon(item)" class="size-3.5" />
    </span>
    <span class="min-w-0">
      <b class="block text-[13px] leading-4 font-semibold wrap-anywhere">
        {{ item.name }}
      </b>
      <span class="block text-xs leading-[15px] wrap-anywhere">
        {{ item.reason }}
      </span>
    </span>
  </span>
</template>
