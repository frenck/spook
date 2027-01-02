<script setup lang="ts">
/**
 * What the home never goes below, at the top of Always on: the title, the
 * number and its kWh a day, and one bar for what the meters I know place
 * and what I cannot place, hatched. Beside the picture, and on a phone as
 * a card of its own above the rooms.
 *
 * When a counted meter has no number this week, a line says a part is
 * missing, and how many meters: what it holds could be in either part, and
 * it can change which days count, so no bound either way.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { AlwaysOnHome } from "../../xray-always-on";
import {
  kwhADayText,
  reasonSentence,
  wattsOf,
  wattsText,
} from "../../xray-always-on-words";

const props = defineProps<{
  reading: AlwaysOnHome;
  /** The names of the sources the home misses hours of. */
  parts: string[];
  /** On a phone, above the rooms: no title, a smaller number. */
  compact?: boolean;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const home = computed(() => {
  const { watts, kwh_a_day: kwh } = props.reading.home;
  return watts === null
    ? undefined
    : {
        ...wattsOf(watts, language.value),
        line: t("xray.energy.always_on.home_line", {
          watts: wattsText(watts, language.value),
        }),
        kwh: kwhADayText(kwh ?? 0, language.value, t),
      };
});

const reason = computed(() => {
  const { reason: why, from } = props.reading.home;
  return why === null
    ? undefined
    : reasonSentence(
        why,
        { from, parts: props.parts, language: language.value },
        t,
      );
});

const placedText = computed(() => {
  const { placed } = props.reading;
  return placed === null
    ? undefined
    : t("xray.energy.always_on.placed", {
        value: wattsText(placed, language.value),
      });
});

const notPlacedText = computed(() => {
  const { notPlaced } = props.reading;
  return notPlaced === null
    ? undefined
    : t("xray.energy.always_on.not_placed", {
        value: wattsText(notPlaced, language.value),
      });
});

const partMissing = computed(() =>
  props.reading.partMissing
    ? {
        title: t("xray.energy.always_on.part_missing"),
        count: t("xray.energy.always_on.part_missing_count", {
          count: props.reading.withoutNumber,
        }),
      }
    : undefined,
);

/** The bar under the number: placed, then what I cannot place, hatched. */
const split = computed(() => {
  const { home: answer, placed } = props.reading;
  if (answer.watts === null || placed === null || answer.watts <= 0) {
    return undefined;
  }
  const placedShare = Math.min(placed / answer.watts, 1);
  return { placed: placedShare, notPlaced: 1 - placedShare };
});
</script>

<template>
  <div data-xray-always-on-total>
    <h2
      v-if="!compact"
      class="font-display text-2xl font-bold tracking-tight text-highlighted"
    >
      {{ t("xray.energy.always_on.title") }}
    </h2>
    <p v-if="!compact" class="mt-1 text-[13.5px] text-muted">
      {{ t("xray.energy.always_on.lead") }}
    </p>

    <p
      class="flex flex-wrap items-baseline gap-x-2"
      :class="compact ? '' : 'mt-2'"
      data-xray-always-on-home
    >
      <template v-if="home">
        <span class="sr-only">{{ home.line }}</span>
        <span
          class="font-display leading-none font-bold tracking-tight text-(--xray-always)"
          :class="compact ? 'text-[36px]' : 'text-[44px]'"
          aria-hidden="true"
        >
          {{ home.number
          }}<span
            class="ms-1"
            :class="compact ? 'text-[24px]' : 'text-[30px]'"
            >{{ home.unit }}</span
          >
        </span>
        <span class="text-[13.5px] text-muted">{{ home.kwh }}</span>
      </template>
      <span
        v-else
        class="font-display text-[22px] leading-tight font-bold text-muted"
      >
        {{ t("xray.energy.always_on.home_unknown") }}
      </span>
    </p>
    <p
      v-if="reason"
      class="mt-1 text-[13px] text-warning"
      data-xray-always-on-home-reason
    >
      {{ reason }}
    </p>

    <span
      v-if="split"
      class="xray-energy-bar mt-3 block h-2!"
      data-split
      data-always
      aria-hidden="true"
    >
      <span :style="{ width: `${split.placed * 100}%` }" />
      <span
        :style="{
          insetInlineStart: `${split.placed * 100}%`,
          width: `${split.notPlaced * 100}%`,
        }"
      />
    </span>
    <p
      v-if="placedText"
      class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted"
    >
      <span class="flex items-center gap-1.5" data-xray-always-on-placed>
        <span
          class="size-2 shrink-0 rounded-[3px] bg-(--xray-always)"
          aria-hidden="true"
        />
        {{ placedText }}
      </span>
      <span
        v-if="notPlacedText && split"
        class="flex items-center gap-1.5"
        data-xray-always-on-not-placed
      >
        <span
          class="xray-always-hatch size-2 shrink-0 rounded-[3px]"
          aria-hidden="true"
        />
        {{ notPlacedText }}
      </span>
    </p>
    <p
      v-if="partMissing"
      class="mt-2 flex items-start gap-1.5 text-[12.5px] leading-snug text-warning"
      data-xray-always-on-part-missing
    >
      <UIcon
        name="i-mdi-help-circle-outline"
        class="mt-px size-3.5 shrink-0"
        aria-hidden="true"
      />
      <span>
        <strong class="font-semibold">{{ partMissing.title }}.</strong>
        {{ partMissing.count }}
      </span>
    </p>
  </div>
</template>
