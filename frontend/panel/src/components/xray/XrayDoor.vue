<script setup lang="ts">
/**
 * A door out of a room: where a link really leaves it. The other room, what
 * links the two, and the way in. A link: selecting it steps into that room.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import type { PlacedDoor } from "../../xray-area";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  door: PlacedDoor;
  name: string;
  floor: string | undefined;
  icon: string;
  words: string;
  /** Up or down a floor, or along on the same one. */
  arrow: "up" | "down" | "along";
  /** The open device goes through it. */
  lit: boolean;
}>();
const t = useStrings();
const route = useRoute();

// Into the next room in the lens and the view it was in.
const to = computed(() => ({
  path:
    props.door.door.area === null
      ? "/xray/no-room"
      : `/xray/area/${encodeURIComponent(props.door.door.area)}`,
  query: keptQuery(route.query),
}));

const ARROWS = {
  up: "i-mdi-arrow-up",
  down: "i-mdi-arrow-down",
  along: "i-mdi-arrow-right",
} as const;
</script>

<template>
  <RouterLink
    :to="to"
    class="xray-door absolute flex flex-col"
    :style="{
      left: `${door.x}px`,
      top: `${door.y}px`,
      width: `${door.width}px`,
      minHeight: `${door.height}px`,
    }"
    :data-lit="lit || undefined"
    :aria-label="t('xray.room.door.label', { area: name, text: words })"
    data-xray-door
  >
    <span
      class="flex items-center gap-1.75 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
      aria-hidden="true"
    >
      <XrayIcon :name="icon" class="size-4 shrink-0 text-(--xray-muted)" />
      <span class="truncate">{{ name }}</span>
      <small
        v-if="floor"
        class="truncate text-xs font-medium text-(--xray-dimmed)"
      >
        {{ floor }}
      </small>
    </span>
    <span class="mt-1.5" aria-hidden="true">{{ words }}</span>
    <span
      class="mt-2 flex items-center gap-1 text-[12.5px] font-semibold text-(--xray-primary)"
      aria-hidden="true"
    >
      <UIcon :name="ARROWS[arrow]" class="size-3.5" />
      {{ t("xray.room.door.step_in") }}
    </span>
  </RouterLink>
</template>
