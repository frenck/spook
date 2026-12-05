<script setup lang="ts">
/**
 * What the home uses, at the top of the Energy lens: the title, when it
 * was read, the number, how much of it the meters place, and one bar for
 * placed and not placed. Beside the picture, and on a phone as a card of
 * its own above the rooms.
 *
 * Without energy settings: only the title and what it shows instead.
 */
import { timeOptionsOf } from "@spook/shared/time";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { EnergyHome } from "../../xray-energy-home";
import { amountOf, amountText } from "../../xray-energy-words";

const props = defineProps<{
  reading: EnergyHome;
  /** When the states were read, for Now. */
  at: Date;
  /** On a phone, above the rooms: no title, a smaller number. */
  compact?: boolean;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const when = computed(() => props.reading.when);

const home = computed(() =>
  props.reading.home === null
    ? undefined
    : amountOf(props.reading.home, when.value, language.value),
);

const lead = computed(() => {
  if (!props.reading.setUp) {
    const { sensors, rooms } =
      when.value === "now"
        ? props.reading.powerSensors
        : props.reading.notCounted;
    return t(`xray.energy.side.not_set_up_lead_${when.value}`, {
      count: sensors,
      rooms,
    });
  }
  if (when.value === "now") {
    return t("xray.energy.side.now_lead", {
      time: new Intl.DateTimeFormat(language.value, {
        weekday: "long",
        hour: "2-digit",
        minute: "2-digit",
        ...timeOptionsOf(hass.value),
      }).format(props.at),
    });
  }
  if (props.reading.until === null) {
    return t("xray.energy.side.today_lead_nothing");
  }
  return t("xray.energy.side.today_lead", {
    time: new Intl.DateTimeFormat(language.value, {
      hour: "2-digit",
      minute: "2-digit",
      ...timeOptionsOf(hass.value),
    }).format(new Date(props.reading.until)),
  });
});

const placedSentence = computed(() => {
  const { placed, placedAtLeast } = props.reading;
  if (placed === null || props.reading.home === null) {
    return undefined;
  }
  const value = amountText(placed, when.value, language.value);
  return placedAtLeast
    ? t("xray.energy.side.place_at_least", { value })
    : t("xray.energy.side.place", { value });
});

/** The bar under the number: placed, then what is not, of the home. */
const split = computed(() => {
  const { home: used, placed, notPlaced } = props.reading;
  if (used === null || placed === null || used <= 0) {
    return undefined;
  }
  const placedShare = Math.min(placed / used, 1);
  return {
    placed: placedShare,
    notPlaced: 1 - placedShare,
    placedText: t("xray.energy.side.placed", {
      value: amountText(placed, when.value, language.value),
    }),
    notPlacedText:
      notPlaced === null
        ? undefined
        : t("xray.energy.side.not_placed", {
            value: amountText(notPlaced, when.value, language.value),
          }),
  };
});
</script>

<template>
  <div>
    <h2
      v-if="!compact"
      class="font-display text-2xl font-bold tracking-tight text-highlighted"
    >
      {{ t(`xray.energy.side.title_${when}`) }}
    </h2>
    <p class="mt-1 text-[13.5px] text-muted">{{ lead }}</p>

    <p
      v-if="reading.setUp"
      class="mt-2 flex flex-wrap items-baseline gap-x-2"
      data-xray-energy-home
    >
      <span
        v-if="home"
        class="font-display leading-none font-bold tracking-tight text-highlighted"
        :class="compact ? 'text-[36px]' : 'text-[44px]'"
      >
        {{ home.number
        }}<span class="ms-1" :class="compact ? 'text-[24px]' : 'text-[30px]'">{{
          home.unit
        }}</span>
      </span>
      <span
        v-else
        class="font-display text-[22px] leading-tight font-bold text-muted"
      >
        {{ t("xray.energy.side.not_known") }}
      </span>
      <span
        v-if="placedSentence"
        class="text-[13.5px] text-muted"
        data-xray-energy-placed
      >
        {{ placedSentence }}
      </span>
      <span
        v-else-if="home && when === 'today'"
        class="text-[13.5px] text-muted"
      >
        {{ t("xray.energy.side.so_far") }}
      </span>
    </p>

    <template v-if="split">
      <span
        class="xray-energy-bar mt-3 block h-2!"
        data-split
        aria-hidden="true"
      >
        <span :style="{ width: `${split.placed * 100}%` }" />
        <span
          :style="{
            left: `${split.placed * 100}%`,
            width: `${split.notPlaced * 100}%`,
          }"
        />
      </span>
      <p class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted">
        <span class="flex items-center gap-1.5">
          <span
            class="size-2 rounded-[3px] bg-(--xray-fill)"
            aria-hidden="true"
          />
          {{ split.placedText }}
        </span>
        <span v-if="split.notPlacedText" class="flex items-center gap-1.5">
          <span
            class="size-2 rounded-[3px] bg-(--xray-border-2)"
            aria-hidden="true"
          />
          {{ split.notPlacedText }}
        </span>
      </p>
    </template>
  </div>
</template>
