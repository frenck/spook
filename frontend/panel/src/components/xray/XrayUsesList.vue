<script setup lang="ts">
/**
 * The What uses it lens as a list: per floor its rooms, each with what uses
 * something in it and how many of its things are found nowhere. For a
 * phone, a screen reader, or anyone who would rather read.
 *
 * Beside it, the same words as beside the picture. On a phone they come
 * first: what is used the most is the answer, the rooms are the detail.
 */
import type { XrayUsageCount } from "@spook/shared/websocket/xray-usage-counts";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { DrawnArea, DrawnDevice, DrawnFloor, Home } from "../../xray";
import { inListOrder } from "../../xray-list";
import type { UsesHome } from "../../xray-uses";
import { roomSentence, thingSentence } from "../../xray-uses-words";
import XrayUsesSide from "./XrayUsesSide.vue";
import XrayIcon from "./XrayIcon.vue";
import XrayOutsideTag from "./XrayOutsideTag.vue";

const props = defineProps<{
  home: Home;
  reading: UsesHome;
  /** On a floor's page, for the words beside it: see `XrayUsesSide.vue`. */
  floor?: DrawnFloor;
  floorCount?: XrayUsageCount;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

/**
 * Every thing of a room and what uses it, for a screen reader: the picture
 * shows it with icons only, the row says the room as a whole.
 */
const thingsSaid = (devices: readonly DrawnDevice[]) =>
  devices.map((device) => ({
    id: device.id,
    said: t("xray.uses.list.thing", {
      device: device.name,
      said: thingSentence(
        props.reading.things.get(device.id)!,
        language.value,
        t,
      ),
    }),
  }));

const rowOf = (area: DrawnArea) => ({
  key: area.id,
  name: area.name,
  outside: area.outside,
  icon: areaIcon(area.icon),
  path: `/xray/area/${encodeURIComponent(area.id)}`,
  said: roomSentence(props.reading.rooms.get(area.id)!, language.value, t),
  things: thingsSaid(area.devices),
});

// Floors as Home Assistant orders them, then the rooms on none, then No room
// yet.
const groups = computed(() => {
  const groups: {
    key: string;
    title?: string;
    outside?: boolean;
    rows: ReturnType<typeof rowOf>[];
  }[] = inListOrder(props.home.floors)
    .filter((floor) => floor.areas.length > 0)
    .map((floor) => ({
      key: `floor:${floor.id}`,
      title: floor.name,
      outside: floor.outside,
      rows: floor.areas.map(rowOf),
    }));

  if (props.home.loose.length > 0) {
    groups.push({
      key: "loose",
      // One roof without floors names no floor at all.
      title:
        props.home.floors.length > 0
          ? t("xray.uses.list.loose")
          : t("xray.uses.list.rooms"),
      rows: props.home.loose.map(rowOf),
    });
  }

  if (props.home.noRoom.length > 0) {
    // Its row says its name: a heading above it would say it twice.
    groups.push({
      key: "no_room",
      rows: [
        {
          key: "",
          name: t("xray.corner.title"),
          outside: false,
          icon: "i-mdi-help-circle-outline",
          path: "/xray/no-room",
          said: roomSentence(props.reading.rooms.get(null)!, language.value, t),
          things: thingsSaid(props.home.noRoom),
        },
      ],
    });
  }

  return groups;
});
</script>

<template>
  <div class="mx-auto w-full max-w-300 px-3 pt-4 pb-14 sm:px-8 sm:pt-6">
    <div class="mb-4 flex flex-col gap-3 sm:mb-6">
      <slot name="bar" />
    </div>

    <div class="flex flex-col gap-6 lg:flex-row lg:items-start">
      <section
        class="order-2 flex min-w-0 flex-1 flex-col gap-6 lg:order-1"
        :aria-label="t('xray.uses.list.label')"
        data-xray-uses-list
      >
        <div v-for="group in groups" :key="group.key">
          <h2
            v-if="group.title"
            class="mb-2 flex flex-wrap items-center gap-2 text-[13px] font-semibold text-highlighted"
          >
            {{ group.title }}
            <XrayOutsideTag v-if="group.outside" />
          </h2>
          <ul
            class="overflow-hidden rounded-2xl border border-default bg-default shadow-xs"
          >
            <li
              v-for="row in group.rows"
              :key="row.key"
              class="border-t border-default first:border-t-0"
              :data-xray-uses-row="row.key"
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
                    {{ row.said }}
                  </span>
                </span>
                <UIcon
                  name="i-mdi-chevron-right"
                  class="size-4 shrink-0 text-dimmed group-hover:text-default"
                />
              </RouterLink>
              <ul v-if="row.things.length > 0" class="sr-only">
                <li
                  v-for="thing in row.things"
                  :key="thing.id"
                  :data-xray-uses-said="thing.id"
                >
                  {{ thing.said }}
                </li>
              </ul>
            </li>
          </ul>
        </div>
      </section>

      <XrayUsesSide
        class="order-1 rounded-2xl border border-default bg-default lg:order-2 lg:w-85 lg:shrink-0"
        :reading="reading"
        :floor="floor"
        :floor-count="floorCount"
        in-list
      />
    </div>
  </div>
</template>
