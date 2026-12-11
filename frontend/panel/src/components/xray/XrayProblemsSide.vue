<script setup lang="ts">
/**
 * Beside the whole home through the Problems lens, in words: what wants a
 * look, by why. What is not reachable, what runs low, the repairs where
 * they sit, and the repairs that sit nowhere in the house.
 *
 * Only shows. A device leads to its room, a repair to Home Assistant's
 * repairs page: that is where it is fixed, or ignored.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type {
  XrayProblemRepair,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { repairKey } from "../../composables/xray-from-repair";
import { keptQuery } from "../../composables/xray-lens";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { momentWords } from "../../xray-focus-words";
import {
  deviceSentences,
  lookIcon,
  repairBy,
  repairTitle,
  shownBy,
  sortedDevices,
  type LookFilter,
} from "../../xray-problems";
import XrayFromRepairSide from "./XrayFromRepairSide.vue";

const props = defineProps<{
  problems: XrayProblems;
  overview: XrayOverview;
  /** Only one kind, like the house shows under the filter. */
  filter?: LookFilter;
  /** The repair the page was opened from. */
  fromRepair?: XrayProblemRepair;
  /** On a floor's page: what it counts is this floor's. */
  floor?: boolean;
  /** On a floor's page: a repair it counts counts on another floor too. */
  apart?: boolean;
}>();
defineSlots<{ legend?: () => unknown }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();

// Where every repair is, fixed or ignored: Home Assistant opens no single
// one by address.
const REPAIRS_PATH = "/config/repairs";

const when = (at: string) => momentWords(at, hass.value);
const entityName = (entityId: string) =>
  (hass.value.states[entityId]?.attributes.friendly_name as
    string | undefined) ?? entityId;

const areaName = (areaId: string | null) =>
  areaId === null
    ? t("xray.look.no_room")
    : (props.overview.areas.find((area) => area.id === areaId)?.name ?? areaId);
const floorName = (floorId: string) =>
  props.overview.floors.find((floor) => floor.id === floorId)?.name ?? floorId;

const roomTo = (areaId: string | null) => ({
  path:
    areaId === null
      ? "/xray/no-room"
      : `/xray/area/${encodeURIComponent(areaId)}`,
  query: keptQuery(route.query),
});

const counts = computed(() => props.problems.counts);
const shows = (kind: "unreachable" | "low" | "repair") =>
  shownBy(props.filter ?? "all", kind);
const nothing = computed(
  () => counts.value.devices === 0 && counts.value.repairs === 0,
);

// The rooms with something, of all the rooms there are.
const rooms = computed(() => {
  const places = props.problems.places.filter((place) => place.area !== null);
  return {
    count: places.filter(
      (place) => place.devices.length > 0 || place.repairs.length > 0,
    ).length,
    total: places.length,
  };
});

const devicesOf = (mark: "unreachable" | "low") =>
  sortedDevices(props.problems, Object.keys(props.problems.devices))
    .filter(([, device]) => device.mark === mark)
    .map(([id, device]) => ({
      id,
      name: device.name,
      area: device.area,
      sentences: deviceSentences(device, when, entityName, t),
    }));

const unreachable = computed(() => devicesOf("unreachable"));
const low = computed(() => devicesOf("low"));

/** Where a repair sits, in words: its rooms, or its floors. */
const whereOf = (repair: XrayProblemRepair): string =>
  [
    ...repair.floors.map((floor) =>
      t("xray.look.side.on_floor", { floor: floorName(floor) }),
    ),
    ...repair.areas.map(areaName),
  ].join(", ");

const notInHouse = computed(
  () => new Set(props.problems.not_in_house.flatMap((group) => group.repairs)),
);

// The repair the page was opened from: first, and marked.
const cameFrom = computed(() =>
  props.fromRepair ? repairKey(props.fromRepair) : null,
);
const repairs = computed(() =>
  Object.entries(props.problems.repairs)
    .filter(([key]) => !notInHouse.value.has(key))
    .map(([key, repair]) => ({
      key,
      repair,
      title: repairTitle(hass.value, repair),
      by: repairBy(hass.value, repair, t),
      where: whereOf(repair),
    }))
    .sort(
      (one, other) =>
        Number(other.key === cameFrom.value) -
        Number(one.key === cameFrom.value),
    ),
);

const outside = computed(() =>
  props.problems.not_in_house.map((group) => ({
    domain: group.domain,
    name:
      hass.value.localize(`component.${group.domain}.title`) || group.domain,
    repairs: group.repairs
      .map((key) => props.problems.repairs[key])
      .filter((repair) => repair !== undefined)
      .map((repair) => ({
        key: `${repair.domain}.${repair.issue_id}`,
        title: repairTitle(hass.value, repair),
        spook: repair.spook,
      }))
      .sort(
        (one, other) =>
          Number(other.key === cameFrom.value) -
          Number(one.key === cameFrom.value),
      ),
  })),
);

const openRepairs = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(REPAIRS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <aside class="flex flex-col gap-6 p-5" data-xray-look-side>
    <div>
      <h2 class="font-display text-xl font-bold text-highlighted">
        {{ t("xray.look.side.title") }}
      </h2>
      <template v-if="nothing">
        <p class="mt-1 text-sm text-default" data-xray-look-nothing>
          {{ t("xray.look.side.nothing") }}
        </p>
        <p class="mt-1 text-sm text-muted">
          {{ t("xray.look.side.nothing_text") }}
        </p>
      </template>
      <template v-else>
        <p class="mt-1 text-sm text-muted">
          {{
            t("xray.look.side.summary", {
              count: counts.devices + counts.repairs,
              rooms: rooms.count,
              total: rooms.total,
            })
          }}
        </p>
        <p v-if="apart" class="mt-1 text-sm text-muted" data-xray-look-apart>
          {{ t("xray.look.floor.apart") }}
        </p>
      </template>
    </div>

    <XrayFromRepairSide v-if="fromRepair" :repair="fromRepair" />

    <slot name="legend" />

    <section
      v-if="unreachable.length > 0 && shows('unreachable')"
      data-xray-look-section="unreachable"
    >
      <h3 class="xray-look-head">
        {{ t("xray.look.side.unreachable") }}
        <span>{{ unreachable.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="device in unreachable" :key="device.id">
          <RouterLink :to="roomTo(device.area)" class="xray-look-row">
            <span class="xray-look-row-icon" data-kind="unreachable">
              <UIcon :name="lookIcon({ kind: 'unreachable', spook: false })" />
            </span>
            <span class="min-w-0 flex-1">
              <b class="block text-sm font-semibold text-highlighted">
                {{
                  t("xray.look.side.in_area", {
                    device: device.name,
                    area: areaName(device.area),
                  })
                }}
              </b>
              <span
                v-for="sentence in device.sentences"
                :key="sentence"
                class="block text-sm text-muted"
              >
                {{ sentence }}
              </span>
            </span>
            <UIcon name="i-mdi-chevron-right" class="size-4 shrink-0" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="low.length > 0 && shows('low')" data-xray-look-section="low">
      <h3 class="xray-look-head">
        {{ t("xray.look.side.low") }}
        <span>{{ low.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="device in low" :key="device.id">
          <RouterLink :to="roomTo(device.area)" class="xray-look-row">
            <span class="xray-look-row-icon" data-kind="low">
              <UIcon :name="lookIcon({ kind: 'low', spook: false })" />
            </span>
            <span class="min-w-0 flex-1">
              <b class="block text-sm font-semibold text-highlighted">
                {{
                  t("xray.look.side.in_area", {
                    device: device.name,
                    area: areaName(device.area),
                  })
                }}
              </b>
              <span
                v-for="sentence in device.sentences"
                :key="sentence"
                class="block text-sm text-muted"
              >
                {{ sentence }}
              </span>
            </span>
            <UIcon name="i-mdi-chevron-right" class="size-4 shrink-0" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section
      v-if="repairs.length > 0 && shows('repair')"
      data-xray-look-section="repairs"
    >
      <h3 class="xray-look-head">
        {{ t("xray.look.side.repairs") }}
        <span>{{ repairs.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="item in repairs" :key="item.key">
          <a
            :href="REPAIRS_PATH"
            class="xray-look-row"
            :data-came-from="item.key === cameFrom || undefined"
            data-xray-look-repair
            @click="openRepairs"
          >
            <span class="xray-look-row-icon" data-kind="repair">
              <UIcon
                :name="lookIcon({ kind: 'repair', spook: item.repair.spook })"
              />
            </span>
            <span class="min-w-0 flex-1">
              <b class="block text-sm font-semibold text-highlighted">
                {{ item.title }}
              </b>
              <span
                v-if="item.key === cameFrom"
                class="xray-came-from-note"
                data-xray-came-from-note
              >
                <UIcon name="i-mdi-map-marker" class="size-3.5" />
                {{ t("xray.from_repair.this_one") }}
              </span>
              <span class="block text-sm text-muted">
                {{ item.by
                }}<template v-if="item.where">. {{ item.where }}</template
                >.
              </span>
            </span>
            <UIcon name="i-mdi-open-in-new" class="size-4 shrink-0" />
          </a>
        </li>
      </ul>
    </section>

    <section
      v-if="outside.length > 0 && shows('repair')"
      data-xray-look-section="not_in_house"
    >
      <h3 class="xray-look-head">
        {{ t("xray.look.side.not_in_house") }}
        <span>{{ counts.not_in_house }}</span>
      </h3>
      <p class="mb-2 text-sm text-muted">
        {{ t("xray.look.side.not_in_house_text") }}
      </p>
      <div v-for="group in outside" :key="group.domain" class="mt-3">
        <h4 class="text-xs font-semibold text-muted">{{ group.name }}</h4>
        <ul class="divide-y divide-default">
          <li v-for="repair in group.repairs" :key="repair.key">
            <a
              :href="REPAIRS_PATH"
              class="xray-look-row"
              :data-came-from="repair.key === cameFrom || undefined"
              data-xray-look-repair
              @click="openRepairs"
            >
              <span class="xray-look-row-icon" data-kind="repair">
                <UIcon
                  :name="lookIcon({ kind: 'repair', spook: repair.spook })"
                />
              </span>
              <span class="min-w-0 flex-1">
                <b class="block text-sm font-semibold text-highlighted">
                  {{ repair.title }}
                </b>
                <span
                  v-if="repair.key === cameFrom"
                  class="xray-came-from-note"
                  data-xray-came-from-note
                >
                  <UIcon name="i-mdi-map-marker" class="size-3.5" />
                  {{ t("xray.from_repair.this_one") }}
                </span>
              </span>
              <UIcon name="i-mdi-open-in-new" class="size-4 shrink-0" />
            </a>
          </li>
        </ul>
      </div>
    </section>

    <p
      v-if="!nothing && !fromRepair"
      class="rounded-lg border border-dashed border-default p-3 text-sm text-muted"
    >
      <b class="text-default">{{ t("xray.look.side.only_show") }}</b>
      {{ t("xray.look.side.only_show_text") }}
    </p>
  </aside>
</template>
