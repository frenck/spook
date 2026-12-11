<script setup lang="ts">
/**
 * An area in Always on: what it never goes below, with a thin bar for its
 * share of the home's, its kWh a day, a square per device, and at its foot
 * how many measure or why I cannot tell yet. A link: selecting it steps
 * inside, the view kept.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { PlacedTile } from "../../xray";
import type { AlwaysOnRoom } from "../../xray-always-on";
import { roomWords } from "../../xray-always-on-words";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  room: AlwaysOnRoom;
  setUp: boolean;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const area = computed(() => props.tile.area);
const language = computed(() => hass.value.language || "en");

const words = computed(() =>
  roomWords(
    props.room,
    props.floor === undefined
      ? area.value.name
      : t("xray.energy.tile.on_floor", {
          area: area.value.name,
          floor: props.floor,
        }),
    props.setUp,
    language.value,
    t,
  ),
);
</script>

<template>
  <RouterLink
    :to="{
      path: `/xray/area/${encodeURIComponent(area.id)}`,
      query: keptQuery(route.query),
    }"
    class="xray-tile xray-energy-tile absolute flex flex-col"
    :data-outside="tile.outside || undefined"
    :data-nothing="room.room.nothing || undefined"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y}px`,
      width: `${tile.width}px`,
      height: `${tile.height}px`,
    }"
    :aria-label="words.label"
    draggable="false"
    data-xray-area
    :data-xray-always-on-room="area.id"
  >
    <span
      class="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-0.5 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
      aria-hidden="true"
    >
      <span class="flex max-w-full min-w-0 items-start gap-1.75">
        <XrayIcon
          :name="areaIcon(area.icon)"
          class="mt-0.25 size-4.5 shrink-0 text-(--xray-muted)"
        />
        <span class="min-w-0 break-words">{{ area.name }}</span>
      </span>
      <span
        v-if="words.amount"
        class="xray-energy-amount ms-auto"
        data-tile
        data-always
        data-xray-always-on-value
      >
        {{ words.amount.number }}<small>{{ words.amount.unit }}</small>
      </span>
      <span v-else class="xray-energy-count ms-auto">
        {{ room.room.devices }}
      </span>
    </span>

    <template v-if="words.line">
      <span
        v-if="words.amount"
        class="xray-energy-bar mt-2.5"
        data-always
        aria-hidden="true"
      >
        <span
          v-if="room.share !== null && room.share > 0"
          :style="{ width: `${Math.max(room.share * 100, 1.5)}%` }"
        />
      </span>
      <span
        class="xray-energy-share"
        :class="words.amount ? 'mt-1.5' : 'mt-2.5'"
        aria-hidden="true"
        data-xray-always-on-line
      >
        {{ words.line }}
      </span>
    </template>

    <span
      v-if="room.room.devices > 0"
      class="mt-auto flex flex-wrap gap-1.25 pt-2"
      aria-hidden="true"
    >
      <span
        v-for="device in area.devices"
        :key="device.id"
        class="xray-square"
        :data-measures="room.room.measuring.has(device.id) || undefined"
        :data-missing="room.cannotTell.has(device.id) || undefined"
      />
    </span>

    <span
      class="xray-energy-foot"
      :class="room.room.devices > 0 ? 'mt-1.5' : 'mt-auto'"
      :data-tone="words.foot.tone"
      aria-hidden="true"
      data-xray-always-on-foot
    >
      {{ words.foot.text }}
    </span>
  </RouterLink>
</template>
