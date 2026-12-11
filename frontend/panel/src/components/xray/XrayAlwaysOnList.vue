<script setup lang="ts">
/**
 * Always on as a list: the rooms, biggest first, each with what it never
 * goes below, its kWh a day and its share of the home. Then the rooms I
 * cannot tell yet, with the reason. For a phone, a screen reader, or
 * anyone who would rather read.
 *
 * Beside it the same words as beside the picture. On a phone the rooms
 * come first: a card with the number and the switch on top, the rooms
 * right under it, the devices below them.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { AlwaysOnHome } from "../../xray-always-on";
import { roomCannotTell, roomWords } from "../../xray-always-on-words";
import XrayAlwaysOnSide from "./XrayAlwaysOnSide.vue";
import XrayAlwaysOnTotal from "./XrayAlwaysOnTotal.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayIcon from "./XrayIcon.vue";
import XrayOutsideTag from "./XrayOutsideTag.vue";

const props = defineProps<{
  reading: AlwaysOnHome;
  parts: string[];
  /** One floor: what is in no room is on no floor either, so no row. */
  floor?: boolean;
}>();

const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const counted = computed(() =>
  [...props.reading.rooms.values()]
    .filter(
      (room) => room.room.counted && !(props.floor && room.room.area === null),
    )
    .map((room) => {
      const name = room.room.area?.name ?? t("xray.corner.title");
      const outside = room.room.area?.outside === true;
      // The row is said by its label: the tag the eye sees is in it too.
      const said = outside ? `${name}. ${t("xray.outside.title")}` : name;
      return {
        room,
        key: room.room.area?.id ?? "",
        name,
        outside,
        icon: room.room.area
          ? areaIcon(room.room.area.icon)
          : "i-mdi-help-circle-outline",
        path: room.room.area
          ? `/xray/area/${encodeURIComponent(room.room.area.id)}`
          : "/xray/no-room",
        words: roomWords(room, said, props.reading.setUp, language.value, t),
      };
    }),
);

// Biggest first, by name where the numbers are the same.
const rows = computed(() =>
  counted.value
    .filter((row) => row.room.watts !== null)
    .sort(
      (one, other) =>
        other.room.watts! - one.room.watts! ||
        one.name.localeCompare(other.name, language.value),
    ),
);

const cannotTell = computed(() =>
  counted.value
    .filter((row) => row.room.watts === null)
    .map((row) => ({
      ...row,
      reason:
        roomCannotTell(row.room, language.value, t) ??
        t("xray.energy.always_on.room.tile_cannot_tell"),
    })),
);

// The section is named by the first heading it shows: with no room that
// has a number, that is the one of the rooms I cannot tell yet.
const labelledBy = computed(() => {
  if (rows.value.length > 0) {
    return "xray-always-on-rooms-title";
  }
  return cannotTell.value.length > 0
    ? "xray-always-on-cannot-tell-title"
    : undefined;
});
</script>

<template>
  <div class="mx-auto w-full max-w-300 px-3 pt-4 pb-14 sm:px-8 sm:pt-6">
    <div class="mb-4 flex flex-col gap-3 sm:mb-6">
      <slot name="bar" />
    </div>

    <div
      class="mb-6 rounded-2xl border border-default bg-default p-4 shadow-xs lg:hidden"
      data-xray-always-on-compact
    >
      <XrayEnergyWhen when="always_on" class="mb-3" />
      <slot name="total">
        <XrayAlwaysOnTotal :reading="reading" :parts="parts" compact />
      </slot>
    </div>

    <div class="flex flex-col gap-6 lg:flex-row lg:items-start">
      <section
        class="min-w-0 flex-1"
        :aria-labelledby="labelledBy"
        data-xray-always-on-list
      >
        <template v-if="rows.length > 0">
          <h2
            id="xray-always-on-rooms-title"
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
              :data-xray-always-on-row="row.key"
            >
              <RouterLink
                :to="{ path: row.path, query: keptQuery(route.query) }"
                :aria-label="row.words.label"
                class="group flex items-center gap-3 px-3.5 py-3 hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <span
                  class="grid size-9.5 shrink-0 place-items-center rounded-[10px] border border-accented bg-muted text-default"
                  aria-hidden="true"
                >
                  <XrayIcon :name="row.icon" class="size-5" />
                </span>
                <span class="min-w-0 flex-1 leading-snug" aria-hidden="true">
                  <span
                    class="flex flex-wrap items-center gap-x-2 text-[14px] font-semibold text-highlighted"
                  >
                    {{ row.name }}
                    <XrayOutsideTag v-if="row.outside" />
                  </span>
                  <span class="xray-energy-foot block text-[12.5px]!">
                    {{ row.words.line }}
                  </span>
                  <span class="xray-energy-bar mt-1.5 block" data-always>
                    <span
                      v-if="row.room.share !== null && row.room.share > 0"
                      :style="{
                        width: `${Math.max(row.room.share * 100, 1.5)}%`,
                      }"
                    />
                  </span>
                </span>
                <span
                  v-if="row.words.amount"
                  class="xray-energy-amount shrink-0 text-[17px]!"
                  data-always
                  aria-hidden="true"
                  data-xray-always-on-value
                >
                  {{ row.words.amount.number
                  }}<small>{{ row.words.amount.unit }}</small>
                </span>
                <UIcon
                  name="i-mdi-chevron-right"
                  class="size-4 shrink-0 text-dimmed group-hover:text-default"
                />
              </RouterLink>
            </li>
          </ul>
        </template>

        <template v-if="cannotTell.length > 0">
          <h2
            id="xray-always-on-cannot-tell-title"
            class="mb-2 flex items-baseline justify-between text-[13px] font-semibold text-highlighted"
            :class="{ 'mt-6': rows.length > 0 }"
          >
            {{ t("xray.energy.always_on.cannot_tell_title") }}
            <small class="text-xs font-normal text-muted">
              {{ cannotTell.length }}
            </small>
          </h2>
          <ul
            class="overflow-hidden rounded-2xl border border-default bg-default shadow-xs"
          >
            <li
              v-for="row in cannotTell"
              :key="row.key"
              class="border-t border-default first:border-t-0"
              :data-xray-always-on-cannot-tell-room="row.key"
            >
              <RouterLink
                :to="{ path: row.path, query: keptQuery(route.query) }"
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
                  <span class="block text-[12.5px] text-muted">
                    {{ row.reason }}
                  </span>
                </span>
                <UIcon
                  name="i-mdi-chevron-right"
                  class="size-4 shrink-0 text-dimmed group-hover:text-default"
                />
              </RouterLink>
            </li>
          </ul>
        </template>
      </section>

      <slot name="side">
        <XrayAlwaysOnSide
          class="rounded-2xl border border-default bg-default lg:w-85 lg:shrink-0"
          :reading="reading"
          :parts="parts"
          total-above
        />
      </slot>
    </div>
  </div>
</template>
