<script setup lang="ts">
/**
 * The Energy lens as a list: the rooms, biggest first, each with its
 * number and its share of the home. Then the rooms where nothing measures,
 * in one row. For a phone, a screen reader, or anyone who would rather read.
 *
 * Beside it, what the home uses, as beside the picture. On a phone the
 * rooms come first: a card with the number and the Now and Today switch on
 * top, the rooms right under it, and the rest of the words below them.
 */
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { EnergyHome, EnergyRoom } from "../../xray-energy-home";
import { amountOf, rowSentence, shareSentence } from "../../xray-energy-words";
import XrayEnergySide from "./XrayEnergySide.vue";
import XrayEnergyTotal from "./XrayEnergyTotal.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayIcon from "./XrayIcon.vue";
import XrayOutsideTag from "./XrayOutsideTag.vue";

const props = defineProps<{
  reading: EnergyHome;
  energy: XrayEnergy;
  at: Date;
  /** One floor: what is in no room is on no floor either, so no row. */
  floor?: boolean;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

// Biggest first; a room not known after the ones that are, then the rooms
// with sensors nothing adds up. By name where the numbers are the same.
const order = (room: EnergyRoom) => (room.counted ? (room.value ?? -1) : -2);

// No room yet is a row too once something there measures: its meters
// count in what the home places, so its number belongs in the list.
const rows = computed(() =>
  [...props.reading.rooms.values()]
    .filter((room) =>
      room.area === null
        ? !props.floor &&
          (room.counted || room.notCounted > 0 || room.notOnDashboard)
        : !room.nothing,
    )
    .map((room) => ({
      room,
      key: room.area?.id ?? "",
      name: room.area?.name ?? t("xray.corner.title"),
      outside: room.area?.outside === true,
      icon: room.area ? areaIcon(room.area.icon) : "i-mdi-help-circle-outline",
      path: room.area
        ? `/xray/area/${encodeURIComponent(room.area.id)}`
        : "/xray/no-room",
    }))
    .sort(
      (one, other) =>
        order(other.room) - order(one.room) ||
        one.name.localeCompare(other.name, language.value),
    )
    .map((row) => ({
      ...row,
      amount:
        row.room.counted && row.room.value !== null
          ? amountOf(row.room.value, props.reading.when, language.value)
          : undefined,
      share: shareSentence(row.room, props.reading.when, t),
      foot: rowSentence(row.room, props.reading.when, props.reading.setUp, t),
    })),
);

const nothing = computed(() =>
  props.reading.nothing.map((area) => area.name).join(", "),
);
</script>

<template>
  <div class="mx-auto w-full max-w-300 px-3 pt-4 pb-14 sm:px-8 sm:pt-6">
    <div class="mb-4 flex flex-col gap-3 sm:mb-6">
      <slot name="bar" />
    </div>

    <div
      class="mb-6 rounded-2xl border border-default bg-default p-4 shadow-xs lg:hidden"
      data-xray-energy-compact
    >
      <XrayEnergyWhen :when="reading.when" class="mb-3" />
      <slot name="total">
        <XrayEnergyTotal :reading="reading" :at="at" compact />
      </slot>
    </div>

    <div class="flex flex-col gap-6 lg:flex-row lg:items-start">
      <section
        class="min-w-0 flex-1"
        aria-labelledby="xray-energy-rooms-title"
        data-xray-energy-list
      >
        <h2
          id="xray-energy-rooms-title"
          class="mb-2 flex items-baseline justify-between text-[13px] font-semibold text-highlighted"
        >
          {{ t("xray.energy.list.rooms") }}
          <small class="text-xs font-normal text-muted">
            {{ t("xray.energy.list.biggest_first") }}
          </small>
        </h2>

        <ul
          class="overflow-hidden rounded-2xl border border-default bg-default shadow-xs"
        >
          <li
            v-for="row in rows"
            :key="row.key"
            class="border-t border-default first:border-t-0"
            :data-xray-energy-row="row.key"
          >
            <RouterLink
              :to="{
                path: row.path,
                query: keptQuery(route.query),
              }"
              class="group flex items-center gap-3 px-3.5 py-3 hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            >
              <span
                class="grid size-9.5 shrink-0 place-items-center rounded-[10px] border border-accented bg-muted text-default"
                aria-hidden="true"
              >
                <XrayIcon :name="row.icon" class="size-5" />
              </span>
              <span class="min-w-0 flex-1 leading-snug">
                <span
                  class="flex flex-wrap items-center gap-x-2 text-[14px] font-semibold text-highlighted"
                >
                  {{ row.name }}
                  <XrayOutsideTag v-if="row.outside" />
                </span>
                <span
                  class="xray-energy-foot block text-[12.5px]!"
                  :data-tone="row.foot.tone"
                >
                  {{ row.foot.text }}
                </span>
                <span
                  v-if="row.room.counted"
                  class="xray-energy-bar mt-1.5 block"
                  aria-hidden="true"
                >
                  <span
                    v-if="row.room.share !== null && row.room.share > 0"
                    :style="{
                      width: `${Math.max(row.room.share * 100, 1.5)}%`,
                    }"
                  />
                </span>
                <span v-if="row.share" class="sr-only">{{ row.share }}</span>
              </span>
              <span
                v-if="row.amount"
                class="xray-energy-amount shrink-0 text-[17px]!"
                data-xray-energy-value
              >
                <small v-if="row.room.atLeast" class="xray-energy-at-least">
                  {{ t("xray.energy.at_least") }}
                </small>
                {{ row.amount.number }}<small>{{ row.amount.unit }}</small>
              </span>
              <UIcon
                name="i-mdi-chevron-right"
                class="size-4 shrink-0 text-dimmed group-hover:text-default"
              />
            </RouterLink>
          </li>
        </ul>

        <template v-if="reading.nothing.length > 0">
          <h2
            class="mt-6 mb-2 flex items-baseline justify-between text-[13px] font-semibold text-highlighted"
          >
            {{ t("xray.energy.tile.nothing") }}
            <small class="text-xs font-normal text-muted">
              {{ reading.nothing.length }}
            </small>
          </h2>
          <p
            class="flex items-center gap-3 rounded-2xl border border-default bg-default px-3.5 py-3 text-[14px] text-muted shadow-xs"
            data-xray-energy-nothing
          >
            <UIcon
              name="i-mdi-help-circle-outline"
              class="size-5 shrink-0 text-dimmed"
            />
            {{ nothing }}
          </p>
        </template>
      </section>

      <slot name="side">
        <XrayEnergySide
          class="rounded-2xl border border-default bg-default lg:w-85 lg:shrink-0"
          :reading="reading"
          :energy="energy"
          :at="at"
          in-list
          total-above
        />
      </slot>
    </div>
  </div>
</template>
