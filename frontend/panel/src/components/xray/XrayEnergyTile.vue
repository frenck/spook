<script setup lang="ts">
/**
 * An area in the Energy lens: what its meters place, as a number with a
 * thin bar for its share of the home, a square per device, filled for the
 * ones that measure, and at its foot what is missing or how many measure.
 * A link: selecting it steps inside.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { PlacedTile } from "../../xray";
import type { EnergyRoom, EnergyWhen } from "../../xray-energy-home";
import {
  amountOf,
  amountText,
  footSentence,
  sensorsSentence,
  shareSentence,
} from "../../xray-energy-words";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  tile: PlacedTile;
  /** The name of its floor, when it is on one. */
  floor?: string;
  room: EnergyRoom;
  when: EnergyWhen;
  setUp: boolean;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const area = computed(() => props.tile.area);
const language = computed(() => hass.value.language || "en");

const amount = computed(() =>
  props.room.value === null
    ? undefined
    : amountOf(props.room.value, props.when, language.value),
);
const share = computed(() => shareSentence(props.room, props.when, t));
const foot = computed(() =>
  footSentence(props.room, props.when, props.setUp, t),
);

const sensors = computed(() => sensorsSentence(props.room, props.when, t));

// What a screen reader hears: the whole tile in one sentence.
const label = computed(() => {
  const name =
    props.floor === undefined
      ? area.value.name
      : t("xray.energy.tile.on_floor", {
          area: area.value.name,
          floor: props.floor,
        });
  const said = [name];
  if (props.room.counted && props.room.value !== null) {
    const value = amountText(props.room.value, props.when, language.value);
    said.push(
      props.room.atLeast
        ? t("xray.energy.tile.label_at_least", { value })
        : t("xray.energy.tile.label_value", { value }),
    );
  }
  if (share.value) {
    said.push(share.value);
  }
  if (sensors.value) {
    said.push(sensors.value);
  }
  said.push(foot.value.text);
  return said.join(". ");
});
</script>

<template>
  <RouterLink
    :to="{
      path: `/xray/area/${encodeURIComponent(area.id)}`,
      query: keptQuery(route.query),
    }"
    class="xray-tile xray-energy-tile absolute flex flex-col"
    :data-outside="tile.outside || undefined"
    :data-nothing="room.nothing || undefined"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y}px`,
      width: `${tile.width}px`,
      height: `${tile.height}px`,
    }"
    :aria-label="label"
    draggable="false"
    data-xray-area
    :data-xray-energy-room="area.id"
  >
    <!-- The name is the tile: when its number does not fit beside it, the
         number wraps to a line of its own. -->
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
        v-if="room.counted && amount"
        class="xray-energy-amount ms-auto"
        data-tile
        data-xray-energy-value
      >
        <small v-if="room.atLeast" class="xray-energy-at-least">
          {{ t("xray.energy.at_least") }}
        </small>
        {{ amount.number }}<small>{{ amount.unit }}</small>
      </span>
      <span v-else class="xray-energy-count ms-auto">{{ room.devices }}</span>
    </span>

    <span
      v-if="sensors"
      class="xray-energy-share mt-2.5"
      aria-hidden="true"
      data-xray-energy-sensors
    >
      {{ sensors }}
    </span>

    <template v-if="room.counted">
      <span
        class="xray-energy-bar mt-2.5"
        aria-hidden="true"
        data-xray-energy-share
      >
        <span
          v-if="room.share !== null && room.share > 0"
          :style="{ width: `${Math.max(room.share * 100, 1.5)}%` }"
        />
      </span>
      <span v-if="share" class="xray-energy-share mt-1.5" aria-hidden="true">
        {{ share }}
      </span>
    </template>

    <span
      v-if="room.devices > 0"
      class="mt-auto flex flex-wrap gap-1.25 pt-2"
      aria-hidden="true"
    >
      <span
        v-for="device in area.devices"
        :key="device.id"
        class="xray-square"
        :data-measures="room.measuring.has(device.id) || undefined"
        :data-missing="room.missingDevices.has(device.id) || undefined"
      />
    </span>

    <span
      class="xray-energy-foot"
      :class="room.devices > 0 ? 'mt-1.5' : 'mt-auto'"
      :data-tone="foot.tone"
      aria-hidden="true"
      data-xray-energy-foot
    >
      {{ foot.text }}
    </span>
  </RouterLink>
</template>
