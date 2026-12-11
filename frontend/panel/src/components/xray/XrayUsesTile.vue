<script setup lang="ts">
/**
 * An area in the What uses it lens: an icon per thing, by how much it is
 * used, and at its foot what uses something in it. A link: selecting it
 * steps inside.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { saidKey, type PlacedTile } from "../../xray";
import type { UsesHome } from "../../xray-uses";
import XrayUsesChips from "./XrayUsesChips.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  reading: UsesHome;
}>();
const t = useStrings();
const route = useRoute();

const area = computed(() => props.tile.area);

// What a screen reader hears: the whole tile in one sentence.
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
    props.tile.say,
  ].join(" "),
);
</script>

<template>
  <RouterLink
    :to="{
      path: `/xray/area/${encodeURIComponent(area.id)}`,
      query: keptQuery(route.query),
    }"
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
    :data-xray-uses-room="area.id"
  >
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

    <XrayUsesChips
      v-if="area.devices.length > 0"
      class="mt-3"
      :devices="area.devices"
      :reading="reading"
    />
    <!-- One line of 15, as the layout counts it: 12 pixels, like all text at rest. -->
    <span
      v-else
      class="mt-2 text-xs leading-[15px] text-(--xray-dimmed)"
      aria-hidden="true"
    >
      {{ t("xray.area.no_devices") }}
    </span>

    <!-- Neutral: found nowhere is a fact of what I can read, not a warning. -->
    <span
      v-if="tile.say"
      class="xray-say mt-auto shrink-0 text-(--xray-muted)"
      :data-xray-say="saidKey(area.id, tile.say, tile.width)"
      aria-hidden="true"
      data-xray-uses-foot
    >
      {{ tile.say }}
    </span>
  </RouterLink>
</template>
