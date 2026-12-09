<script setup lang="ts">
/**
 * What the squares of Rooms mean: a device, a hub, and what a square says
 * about it. On a floor it floats on the picture; on the whole home it sits
 * in the frame under it. On a phone, only the names of the marks.
 */
import { useStrings } from "../../composables/strings";
import type { Mark } from "../../xray";

const t = useStrings();

const ITEMS: { mark: Mark; key: string; text?: string }[] = [
  { mark: "device", key: "device" },
  { mark: "hub", key: "hub", text: "hub_text" },
  { mark: "unreachable", key: "unreachable" },
  { mark: "low", key: "low" },
  { mark: "off", key: "off" },
];
</script>

<template>
  <ul
    class="xray-float flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-2 text-xs sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5 sm:py-2.5 sm:text-[12.5px] font-semibold text-(--xray-text)"
    :aria-label="t('xray.legend.label')"
    data-xray-legend
    @pointerdown.stop
    @wheel.stop
  >
    <li v-for="item in ITEMS" :key="item.mark" class="flex items-center gap-2">
      <span class="xray-square" :data-mark="item.mark" aria-hidden="true" />
      {{ t(`xray.legend.${item.key}`) }}
      <span
        v-if="item.text"
        class="font-normal text-(--xray-dimmed) max-sm:hidden"
        data-xray-legend-text
      >
        {{ t(`xray.legend.${item.text}`) }}
      </span>
    </li>
  </ul>
</template>
