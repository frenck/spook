<script setup lang="ts">
/**
 * Beside one floor through the Energy lens, in words: what its rooms add
 * up to, its part of the whole home, and where nothing measures or what
 * nothing adds up. Added up from the tiles, never measured per floor: the
 * side says so, so nobody reads it as a meter of its own.
 *
 * On a phone, compact: the number and its part, as a card above the rooms.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { EnergyFloor } from "../../xray-energy-floor";
import type { EnergyShows } from "../../xray-energy-home";
import { amountOf } from "../../xray-energy-words";

const props = defineProps<{
  total: EnergyFloor;
  shows: EnergyShows;
  /** On a phone, above the rooms: no title, a smaller number. */
  compact?: boolean;
  /** On a phone, a compact one above the rooms says the number. */
  totalAbove?: boolean;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

// Always on is watts, like Now.
const amount = computed(() =>
  props.total.value === null
    ? undefined
    : amountOf(
        props.total.value,
        props.shows === "today" ? "today" : "now",
        language.value,
      ),
);

const share = computed(() => {
  const { share } = props.total;
  if (share === null) {
    return undefined;
  }
  const percent = Math.round(share * 100);
  return {
    width: share,
    text:
      percent < 1 && share > 0
        ? t(`xray.energy.floor.under_one_${props.shows}`)
        : t(`xray.energy.floor.share_${props.shows}`, { share: percent }),
  };
});

// Always on calls a lower bound a part missing: it never says at least.
const lowerBound = computed(() =>
  props.total.atLeast && props.shows !== "always_on"
    ? t("xray.energy.at_least")
    : undefined,
);

const nothing = computed(() =>
  props.total.nothing.map((area) => area.name).join(", "),
);
</script>

<template>
  <component
    :is="compact ? 'div' : 'aside'"
    :class="compact ? undefined : 'p-5 sm:p-6'"
    data-xray-energy-floor-side
  >
    <h2
      v-if="!compact"
      class="font-display text-2xl font-bold tracking-tight text-highlighted"
    >
      {{ total.floor.name }}
    </h2>
    <p class="mt-1 text-[13.5px] text-muted">
      {{ t(`xray.energy.floor.lead_${shows}`) }}
    </p>

    <p
      class="mt-2 flex flex-wrap items-baseline gap-x-2"
      :class="{ 'max-lg:hidden': totalAbove }"
      data-xray-energy-floor-total
    >
      <span
        v-if="amount"
        class="font-display leading-none font-bold tracking-tight text-highlighted"
        :class="compact ? 'text-[36px]' : 'text-[44px]'"
      >
        <small v-if="lowerBound" class="xray-energy-at-least">
          {{ lowerBound }}
        </small>
        {{ amount.number
        }}<span class="ms-1" :class="compact ? 'text-[24px]' : 'text-[30px]'">{{
          amount.unit
        }}</span>
      </span>
      <span
        v-else
        class="font-display text-[22px] leading-tight font-bold text-muted"
      >
        {{ t("xray.energy.side.not_known") }}
      </span>
    </p>

    <div v-if="share" :class="{ 'max-lg:hidden': totalAbove }">
      <span class="xray-energy-bar mt-3 block h-2!" aria-hidden="true">
        <span :style="{ width: `${share.width * 100}%` }" />
      </span>
      <p class="mt-2 text-[12.5px] text-muted" data-xray-energy-floor-share>
        {{ share.text }}
      </p>
    </div>

    <p
      v-if="total.atLeast && shows === 'always_on'"
      class="mt-2 text-[12.5px] text-muted"
      data-xray-energy-floor-part-missing
    >
      {{ t("xray.energy.always_on.part_missing") }}
    </p>

    <template v-if="!compact">
      <p class="mt-4 text-[13.5px] text-muted">
        {{ t("xray.energy.floor.added_up") }}
      </p>

      <p
        v-if="total.nothing.length"
        class="mt-4 text-[13.5px] text-muted"
        data-xray-energy-floor-nothing
      >
        {{ t("xray.energy.floor.nothing", { count: total.nothing.length }) }}
        {{ nothing }}
      </p>
      <p
        v-else
        class="mt-4 text-[13.5px] text-muted"
        data-xray-energy-floor-every-room
      >
        {{ t("xray.energy.floor.every_room") }}
      </p>

      <p
        v-if="total.notCounted.sensors > 0 && shows !== 'always_on'"
        class="mt-4 text-[13.5px] text-muted"
        data-xray-energy-floor-not-counted
      >
        <b class="font-semibold text-highlighted">
          {{ t("xray.energy.side.not_counted_title") }}
        </b>
        <br />
        {{
          t(`xray.energy.side.not_counted_${shows}`, {
            count: total.notCounted.sensors,
            rooms: total.notCounted.rooms,
          })
        }}
        {{ t("xray.energy.side.not_counted_text") }}
      </p>
    </template>
  </component>
</template>
