<script setup lang="ts">
/**
 * A room on the page of one automation or script: the things it touches
 * there, an icon each with a mark per role, how many of the room's things
 * that is, and what it does there in words. A room it does not come to is
 * only its name, faded.
 *
 * Each icon opens that device under What uses it. The room itself is no
 * link: the icons in it are.
 */
import { computed } from "vue";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { saidKey, type PlacedTile } from "../../xray";
import type { PlaceRoom } from "../../xray-place";
import XrayPlaceChips from "./XrayPlaceChips.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  /** What it touches there, undefined when it does not come here. */
  room?: PlaceRoom;
  /** Cut in two by the edge of the picture at rest: not drawn. */
  beyond?: boolean;
}>();
const t = useStrings();

const area = computed(() => props.tile.area);

// What a screen reader hears: the room, how much of it, then what happens
// there.
const share = computed(() =>
  props.room
    ? t("xray.uses.place.share", {
        count: props.room.devices.length,
        of: props.room.of,
      })
    : undefined,
);
const label = computed(() =>
  [area.value.name, props.floor, share.value, props.tile.say]
    .filter((part) => part !== undefined && part !== "")
    .join(". "),
);
</script>

<template>
  <section
    class="xray-tile xray-place-tile absolute flex flex-col"
    :data-outside="tile.outside || undefined"
    :data-faded="room ? undefined : ''"
    :data-beyond="beyond ? '' : undefined"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y}px`,
      width: `${tile.width}px`,
      height: `${tile.height}px`,
    }"
    :aria-label="label"
    data-xray-area
    :data-xray-place-room="area.id"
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
      <span
        v-if="room"
        class="ms-auto shrink-0 ps-1 text-[13px] text-(--xray-muted)"
        data-xray-place-share
      >
        {{ share }}
      </span>
    </span>

    <XrayPlaceChips v-if="room" class="mt-3.5" :devices="room.devices" />

    <span
      v-if="tile.say"
      class="xray-say xray-place-say mt-auto shrink-0 text-(--xray-muted)"
      :data-xray-say="saidKey(area.id, tile.say, tile.width)"
      aria-hidden="true"
    >
      {{ tile.say }}
    </span>
  </section>
</template>
