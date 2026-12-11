<script setup lang="ts">
/**
 * An area through the Problems lens: what wants a look in it, a line each,
 * and at its foot what is fine. A room where nothing does is faded. Under
 * a filter it says what the filter shows: a room with only other problems
 * is faded too, and says so. A link: selecting it steps inside, through
 * the same lens.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import type { PlacedTile } from "../../xray";
import {
  onlyOtherProblems,
  shownDevices,
  TILE_ITEMS,
  type LookRoom,
} from "../../xray-problems";
import XrayProblemsLine from "./XrayProblemsLine.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  room: LookRoom | undefined;
  /** Cut in two by the edge of the picture at rest: not drawn. */
  beyond?: boolean;
  /** The key of the repair the page was opened from. */
  cameFrom?: string | null;
}>();
const t = useStrings();
const route = useRoute();

const area = computed(() => props.tile.area);
const items = computed(() => props.room?.items ?? []);
const shown = computed(() => items.value.slice(0, TILE_ITEMS));
const more = computed(() => items.value.length - shown.value.length);
const fine = computed(() => props.room?.fine ?? area.value.devices.length);
// All fine only when Problems said so: a room it has not answered for yet
// is unknown, and one the filter left something out of is not calm.
const allFine = computed(
  () =>
    props.room !== undefined && items.value.length === 0 && !props.room.hidden,
);
const total = computed(() => props.room?.total ?? area.value.devices.length);
// The filter left out all there is here: faded, but never "All fine".
const other = computed(() => onlyOtherProblems(props.room));
// The counts follow the filter: what the lines show, not what it left out.
const devices = computed(() => shownDevices(props.room));
const repairs = computed(() => items.value.length - devices.value);
const hidden = computed(() => props.room?.hidden ?? 0);

// What a screen reader hears: the room, its counts in words, and every
// line, not only those shown. "1 of 5" on the tile counts devices; the
// repairs are lines of their own, so they get their own count here. What
// the filter left out is said too, so no room sounds fine that is not.
const label = computed(() =>
  [
    props.floor === undefined
      ? t("xray.look.tile.label", { area: area.value.name })
      : t("xray.look.tile.label_on_floor", {
          area: area.value.name,
          floor: props.floor,
        }),
    ...(devices.value > 0
      ? [
          t("xray.look.room.summary", {
            count: devices.value,
            total: total.value,
          }),
        ]
      : []),
    ...(repairs.value > 0
      ? [t("xray.look.tile.repairs", { count: repairs.value })]
      : []),
    ...(allFine.value
      ? [t("xray.look.tile.all_fine")]
      : items.value.map((item) =>
          // The pin on the repair it came from, said in words.
          item.key === props.cameFrom
            ? `${item.name}: ${item.reason}. ${t("xray.from_repair.this_one")}.`
            : `${item.name}: ${item.reason}.`,
        )),
    ...(hidden.value > 0
      ? [`${t("xray.look.tile.other", { count: hidden.value })}.`]
      : []),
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
    :data-fine="allFine || other || undefined"
    :data-beyond="beyond ? '' : undefined"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y}px`,
      width: `${tile.width}px`,
      height: `${tile.height}px`,
    }"
    :aria-label="label"
    draggable="false"
    data-xray-area
    :data-xray-look-room="area.id"
  >
    <span
      class="flex min-h-5 items-start gap-1.75 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
      aria-hidden="true"
    >
      <XrayIcon
        :name="areaIcon(area.icon)"
        class="mt-0.25 size-4.5 shrink-0 text-(--xray-muted)"
      />
      <span class="min-w-0 wrap-anywhere">{{ area.name }}</span>
      <span v-if="devices > 0" class="xray-count ms-auto shrink-0 ps-1">
        {{ t("xray.look.tile.of", { count: devices, total }) }}
      </span>
      <span v-else class="xray-count ms-auto shrink-0 ps-1">{{ total }}</span>
    </span>

    <span
      v-if="shown.length > 0"
      class="mt-1.5 flex flex-col gap-1.5"
      aria-hidden="true"
    >
      <XrayProblemsLine
        v-for="item in shown"
        :key="item.key"
        :item="item"
        :came-from="item.key === cameFrom"
      />
      <span
        v-if="more > 0"
        class="text-xs leading-[15px] font-semibold text-(--xray-muted)"
        data-xray-look-more
      >
        {{ t("xray.look.tile.more", { count: more }) }}
      </span>
    </span>

    <span
      class="mt-auto flex items-center gap-2 pt-2.5 text-xs leading-[15px] text-(--xray-dimmed)"
      aria-hidden="true"
    >
      <template v-if="items.length > 0 && fine > 0">
        <span class="flex flex-wrap gap-1.25">
          <span v-for="index in fine" :key="index" class="xray-square" />
        </span>
        <span class="shrink-0">{{
          t("xray.look.tile.fine", { count: fine })
        }}</span>
      </template>
      <template v-else-if="allFine">
        {{ t("xray.look.tile.all_fine") }}
      </template>
      <span v-else-if="other" data-xray-look-other>
        {{ t("xray.look.tile.other", { count: hidden }) }}
      </span>
      <!-- Not known yet: then it says nothing. -->
    </span>
  </RouterLink>
</template>
