<script setup lang="ts">
/**
 * An area in the Connections lens: its icon, its name and how many devices
 * are in it. The devices themselves are drawn over the house, with the
 * lines, so a line never runs under the tile it ends in. A link: selecting
 * it steps inside.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import type { PlacedTile } from "../../xray";
import type { Connections } from "../../xray-connections";
import { tileSentence } from "../../xray-connections-words";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  connections: Connections;
}>();
const t = useStrings();
const route = useRoute();

const area = computed(() => props.tile.area);
const label = computed(() =>
  tileSentence(area.value, props.floor, props.connections, t),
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
  >
    <!--
      Over the lines that cross it: a name is never struck through. A long
      one wraps, never cut: the layout makes the tile taller for its lines.
    -->
    <span
      class="xray-tile-name relative z-1 flex min-h-5 min-w-0 items-start gap-1.75 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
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
      v-if="area.devices.length === 0"
      class="mt-2 truncate text-xs text-(--xray-dimmed)"
      aria-hidden="true"
    >
      {{ t("xray.area.no_devices") }}
    </span>
  </RouterLink>
</template>
