<script setup lang="ts">
/**
 * An area in the picture: its icon, its name, how many things are in it,
 * and a square for each. A link: selecting it steps inside.
 */
import { computed } from "vue";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { saidKey, type PlacedTile } from "../../xray";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  /** What needs a look in it, in words: all of it, not only what it says. */
  heard: string[];
}>();
const t = useStrings();

const area = computed(() => props.tile.area);

// What a screen reader says: the whole tile in one sentence, its floor
// along, and everything that needs a look. Under its squares, the tile only
// has room for the first.
const label = computed(() =>
  [
    props.floor === undefined
      ? t("xray.area.label", {
          area: area.value.name,
          count: area.value.devices.length,
        })
      : t("xray.area.label_on_floor", {
          area: area.value.name,
          floor: props.floor,
          count: area.value.devices.length,
        }),
    ...props.heard,
  ].join(" "),
);

const tone = computed(() =>
  area.value.unreachable.length > 0 ? "bad" : "warn",
);
</script>

<template>
  <RouterLink
    :to="`/xray/area/${encodeURIComponent(area.id)}`"
    class="xray-tile absolute flex flex-col"
    :data-outside="tile.outside || undefined"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y}px`,
      width: `${tile.width}px`,
      height: `${tile.height}px`,
    }"
    :aria-label="label"
    draggable="false"
    data-xray-area
  >
    <span
      v-if="area.unreachable.length > 0 || area.low.length > 0"
      class="absolute -top-2.25 right-2.5 flex gap-1"
      aria-hidden="true"
    >
      <span
        v-if="area.unreachable.length > 0"
        class="xray-flag"
        data-tone="bad"
      >
        <UIcon name="i-mdi-lan-disconnect" class="size-3" />
        {{ area.unreachable.length }}
      </span>
      <span v-if="area.low.length > 0" class="xray-flag" data-tone="warn">
        <UIcon name="i-mdi-battery-alert-variant-outline" class="size-3" />
        {{ area.low.length }}
      </span>
    </span>

    <span
      class="flex min-h-5 min-w-0 items-start gap-1.75 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
      aria-hidden="true"
    >
      <XrayIcon
        :name="areaIcon(area.icon)"
        class="mt-px size-4.5 shrink-0 text-(--xray-muted)"
      />
      <span class="min-w-0 break-words" data-xray-tile-name>{{
        area.name
      }}</span>
      <span class="xray-count ms-auto shrink-0 ps-1">{{
        area.devices.length
      }}</span>
    </span>

    <span
      v-if="area.devices.length > 0"
      class="mt-2.5 flex flex-wrap gap-1.25"
      aria-hidden="true"
    >
      <span
        v-for="device in area.devices"
        :key="device.id"
        class="xray-square"
        :data-mark="device.mark"
      />
    </span>
    <span v-else class="mt-2 text-xs text-(--xray-dimmed)" aria-hidden="true">
      {{ t("xray.area.no_devices") }}
    </span>

    <span
      v-if="tile.say"
      class="xray-say mt-auto shrink-0"
      :data-tone="tone"
      :data-xray-say="saidKey(area.id, tile.say, tile.width)"
      aria-hidden="true"
    >
      {{ tile.say }}
    </span>
  </RouterLink>
</template>
