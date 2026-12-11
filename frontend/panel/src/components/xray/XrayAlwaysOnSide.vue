<script setup lang="ts">
/**
 * Beside Always on, in words: what the home never goes below, what the
 * meters I know place of it, the devices that are always on, biggest
 * first, what is meant to be on, what I cannot place, and what I cannot
 * tell yet. kWh a day, never money: prices change by the hour, and part of
 * what is always on runs on the sun.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { AlwaysOnHome } from "../../xray-always-on";
import { homeGhost, wattsText } from "../../xray-always-on-words";
import SpookGhost from "../SpookGhost.vue";
import XrayAlwaysOnDevices from "./XrayAlwaysOnDevices.vue";
import XrayAlwaysOnTotal from "./XrayAlwaysOnTotal.vue";

const props = defineProps<{
  reading: AlwaysOnHome;
  /** The names of the sources the home misses hours of. */
  parts: string[];
  /** On a phone, a card above the rooms says what the home never goes below. */
  totalAbove?: boolean;
}>();

const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const ghost = computed(() =>
  homeGhost(
    props.reading,
    [...props.reading.devices.values()],
    language.value,
    t,
    props.parts,
  ),
);

// Meters in no room, on no device, like an energy helper: the picture has
// no No room yet corner for them, so what they never go below is said
// here. Like Now and Today do beside the picture.
const noRoom = computed(() => {
  const room = props.reading.rooms.get(null);
  if (!room?.room.counted || room.room.devices > 0) {
    return undefined;
  }

  return {
    text:
      room.watts === null
        ? t("xray.energy.always_on.side_no_room_unknown")
        : t("xray.energy.always_on.side_no_room", {
            value: wattsText(room.watts, language.value),
          }),
    partMissing: room.partMissing,
  };
});

/** What I cannot place, when the meters I know do not explain it all. */
const notPlaced = computed(() => {
  const { home, placed, notPlaced: rest } = props.reading;
  if (home.watts === null || placed === null || rest === null || rest <= 0) {
    return undefined;
  }

  const said = [
    t("xray.energy.always_on.not_placed_text", {
      placed: wattsText(placed, language.value),
      home: wattsText(home.watts, language.value),
    }),
  ];
  if (props.reading.partMissing) {
    said.push(
      t("xray.energy.always_on.part_missing_count", {
        count: props.reading.withoutNumber,
      }),
    );
  }
  if (props.reading.nothing.length > 0) {
    said.push(
      t("xray.energy.always_on.not_placed_nothing", {
        count: props.reading.nothing.length,
      }),
    );
  }
  return { amount: wattsText(rest, language.value), text: said.join(" ") };
});
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-always-on-side>
    <!-- On a phone, the card above the rooms says this. -->
    <div :class="{ 'max-lg:hidden': totalAbove }">
      <XrayAlwaysOnTotal :reading="reading" :parts="parts" />
    </div>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-always-on-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <p
      v-if="noRoom"
      class="text-[12.5px] leading-snug text-muted"
      data-xray-always-on-no-room
    >
      {{ noRoom.text }}
      <span
        v-if="noRoom.partMissing"
        class="block text-warning"
        data-xray-always-on-no-room-part-missing
      >
        {{ t("xray.energy.always_on.room.part_missing_text") }}
      </span>
    </p>

    <XrayAlwaysOnDevices :reading="reading">
      <template #before-cannot-tell>
        <section v-if="notPlaced" data-xray-always-on-section="not_placed">
          <h3
            class="mb-1 flex items-baseline justify-between text-[13px] font-semibold text-highlighted"
          >
            {{ t("xray.energy.always_on.not_placed_title") }}
            <span class="font-normal text-muted">{{ notPlaced.amount }}</span>
          </h3>
          <div class="flex items-start gap-3 py-2.5">
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg border border-default bg-elevated text-muted"
              aria-hidden="true"
            >
              <UIcon name="i-mdi-help-circle-outline" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ t("xray.energy.always_on.not_placed_row") }}
              </strong>
              <span class="text-muted">{{ notPlaced.text }}</span>
            </span>
          </div>
        </section>
      </template>
    </XrayAlwaysOnDevices>
  </aside>
</template>
