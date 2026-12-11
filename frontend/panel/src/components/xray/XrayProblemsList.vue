<script setup lang="ts">
/**
 * The Problems lens as a list, in words: floor by floor, room by room,
 * what wants a look there with every reason. A repair on a floor itself
 * under the floor's name, in none of its rooms. The rooms where nothing
 * does in one line, and last what sits nowhere in the house.
 *
 * Only shows. A room leads to its page, a repair to Home Assistant's
 * repairs page, where it is fixed or ignored.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type {
  XrayProblemPlace,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { momentWords } from "../../xray-focus-words";
import {
  deviceSentences,
  floorRepairs,
  lookIcon,
  repairBy,
  repairTitle,
  shownBy,
  type LookFilter,
  type LookKind,
  type LookRoom,
} from "../../xray-problems";
import XrayOutsideTag from "./XrayOutsideTag.vue";

const props = defineProps<{
  problems: XrayProblems;
  overview: XrayOverview;
  /** What the house shows, under the filter. */
  rooms: Map<string | null, LookRoom>;
  filter: LookFilter;
  /** The repair the page was opened from, by its key: marked in words. */
  cameFrom?: string | null;
}>();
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
// Marked outside, itself or by its floor.
const areaOutside = (areaId: string | null) =>
  props.overview.areas.find((area) => area.id === areaId)?.outside === true;

interface Row {
  key: string;
  kind: LookKind;
  spook: boolean;
  name: string;
  sentences: string[];
  /** A repair: it leads to the repairs page. */
  repair: boolean;
}

/** Every line of a room, in the words of the side. */
const rowsOf = (room: LookRoom): Row[] =>
  room.items.map((item) => {
    const device = props.problems.devices[item.key];
    if (item.kind !== "repair" && device) {
      return {
        key: item.key,
        kind: item.kind,
        spook: false,
        name: item.name,
        sentences: deviceSentences(device, when, entityName, t),
        repair: false,
      };
    }
    return {
      key: item.key,
      kind: item.kind,
      spook: item.spook,
      name: item.name,
      sentences: [`${item.reason}.`],
      repair: true,
    };
  });

const repairRow = (key: string): Row | undefined => {
  const repair = props.problems.repairs[key];
  return repair
    ? {
        key,
        kind: "repair",
        spook: repair.spook,
        name: repairTitle(hass.value, repair),
        sentences: [`${repairBy(hass.value, repair, t)}.`],
        repair: true,
      }
    : undefined;
};

const onFloors = computed(() => floorRepairs(props.problems));

/** The floors in the order of the house, with their rooms that want a look. */
const floors = computed(() => {
  const groups: {
    key: string;
    name: string;
    outside: boolean;
    repairs: Row[];
    rooms: { place: XrayProblemPlace; rows: Row[] }[];
  }[] = [];
  const floorName = (floorId: string | null, place: XrayProblemPlace) =>
    place.area === null
      ? t("xray.look.no_room")
      : floorId === null
        ? t("xray.loose.title")
        : (props.overview.floors.find((floor) => floor.id === floorId)?.name ??
          floorId);

  const floorRows = (floorId: string | null): Row[] =>
    floorId !== null && shownBy(props.filter, "repair")
      ? (onFloors.value.get(floorId) ?? [])
          .map(repairRow)
          .filter((row): row is Row => row !== undefined)
          // The repair the page was opened from leads its floor too.
          .sort(
            (one, other) =>
              Number(other.key === props.cameFrom) -
              Number(one.key === props.cameFrom),
          )
      : [];

  // Every floor first, in the order of the house: one without rooms can
  // still have a repair, like Spook's own about an empty floor.
  for (const floor of props.overview.floors) {
    groups.push({
      key: floor.id,
      name: floor.name,
      outside: floor.outside,
      repairs: floorRows(floor.id),
      rooms: [],
    });
  }

  for (const place of props.problems.places) {
    const key = place.area === null ? "\u0000" : (place.floor ?? "");
    let group = groups.find((each) => each.key === key);
    if (!group) {
      group = {
        key,
        name: floorName(place.floor, place),
        outside: false,
        repairs: floorRows(place.floor),
        rooms: [],
      };
      groups.push(group);
    }
    const room = props.rooms.get(place.area);
    if (room && room.items.length > 0) {
      group.rooms.push({ place, rows: rowsOf(room) });
    }
  }
  return groups.filter(
    (group) => group.rooms.length > 0 || group.repairs.length > 0,
  );
});

// The rooms where nothing wants a look at all, in one line.
const fine = computed(() =>
  props.problems.places
    .filter(
      (place) =>
        place.area !== null &&
        place.devices.length === 0 &&
        place.repairs.length === 0,
    )
    .map((place) => areaName(place.area)),
);

const outside = computed(() =>
  shownBy(props.filter, "repair")
    ? props.problems.not_in_house.map((group) => ({
        domain: group.domain,
        name:
          hass.value.localize(`component.${group.domain}.title`) ||
          group.domain,
        rows: group.repairs
          .map(repairRow)
          .filter((row): row is Row => row !== undefined)
          .sort(
            (one, other) =>
              Number(other.key === props.cameFrom) -
              Number(one.key === props.cameFrom),
          ),
      }))
    : [],
);

const nothing = computed(
  () =>
    props.problems.counts.devices === 0 && props.problems.counts.repairs === 0,
);

const roomTo = (areaId: string | null) => ({
  path:
    areaId === null
      ? "/xray/no-room"
      : `/xray/area/${encodeURIComponent(areaId)}`,
  query: keptQuery(route.query),
});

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
  <div class="flex flex-col gap-6 pb-8" data-xray-look-list>
    <div v-if="nothing" class="rounded-xl border border-default bg-default p-5">
      <p class="text-sm text-default" data-xray-look-nothing>
        {{ t("xray.look.side.nothing") }}
      </p>
      <p class="mt-1 text-sm text-muted">
        {{ t("xray.look.side.nothing_text") }}
      </p>
    </div>

    <section
      v-for="floor in floors"
      :key="floor.key"
      class="flex flex-col gap-3"
      :data-xray-look-list-floor="floor.key"
    >
      <h2 class="xray-look-head flex flex-wrap items-center gap-2">
        {{ floor.name }}
        <XrayOutsideTag v-if="floor.outside" />
      </h2>

      <ul
        v-if="floor.repairs.length > 0"
        class="divide-y divide-default rounded-xl border border-default bg-default px-4"
        data-xray-look-list-floor-repairs
      >
        <li v-for="row in floor.repairs" :key="row.key">
          <a
            :href="REPAIRS_PATH"
            class="xray-look-row"
            :data-came-from="row.key === cameFrom || undefined"
            data-xray-look-repair
            @click="openRepairs"
          >
            <span class="xray-look-row-icon" data-kind="repair">
              <UIcon :name="lookIcon(row)" />
            </span>
            <span class="min-w-0 flex-1">
              <b class="block text-sm font-semibold text-highlighted">
                {{ row.name }}
              </b>
              <span
                v-if="row.key === cameFrom"
                class="xray-came-from-note"
                data-xray-came-from-note
              >
                <UIcon name="i-mdi-map-marker" class="size-3.5" />
                {{ t("xray.from_repair.this_one") }}
              </span>
              <span class="block text-sm text-muted">
                {{ t("xray.look.list.on_floor", { floor: floor.name }) }}
                {{ row.sentences.join(" ") }}
              </span>
            </span>
            <UIcon name="i-mdi-open-in-new" class="size-4 shrink-0" />
          </a>
        </li>
      </ul>

      <article
        v-for="room in floor.rooms"
        :key="room.place.area ?? ''"
        class="rounded-xl border border-default bg-default px-4 pt-3"
        :data-xray-look-list-room="room.place.area ?? ''"
      >
        <RouterLink
          :to="roomTo(room.place.area)"
          class="flex items-center gap-2 font-semibold text-highlighted hover:underline"
        >
          {{ areaName(room.place.area) }}
          <XrayOutsideTag v-if="areaOutside(room.place.area)" />
          <span class="text-sm font-normal text-muted">
            {{
              t("xray.look.room.summary", {
                count: room.place.devices.length,
                total: room.place.total,
              })
            }}
          </span>
          <UIcon name="i-mdi-chevron-right" class="ms-auto size-4" />
        </RouterLink>
        <ul class="divide-y divide-default">
          <li v-for="row in room.rows" :key="row.key">
            <component
              :is="row.repair ? 'a' : 'div'"
              v-bind="row.repair ? { href: REPAIRS_PATH } : {}"
              class="xray-look-row"
              :data-came-from="
                (row.repair && row.key === cameFrom) || undefined
              "
              @click="row.repair ? openRepairs($event) : undefined"
            >
              <span class="xray-look-row-icon" :data-kind="row.kind">
                <UIcon :name="lookIcon(row)" />
              </span>
              <span class="min-w-0 flex-1">
                <b class="block text-sm font-semibold text-highlighted">
                  {{ row.name }}
                </b>
                <span
                  v-if="row.repair && row.key === cameFrom"
                  class="xray-came-from-note"
                  data-xray-came-from-note
                >
                  <UIcon name="i-mdi-map-marker" class="size-3.5" />
                  {{ t("xray.from_repair.this_one") }}
                </span>
                <span
                  v-for="sentence in row.sentences"
                  :key="sentence"
                  class="block text-sm text-muted"
                >
                  {{ sentence }}
                </span>
              </span>
              <UIcon
                v-if="row.repair"
                name="i-mdi-open-in-new"
                class="size-4 shrink-0"
              />
            </component>
          </li>
        </ul>
      </article>
    </section>

    <p
      v-if="fine.length > 0"
      class="text-sm text-muted"
      data-xray-look-list-fine
    >
      {{ t("xray.look.list.fine", { rooms: fine.join(", ") }) }}
    </p>

    <section
      v-if="outside.length > 0"
      class="flex flex-col gap-3"
      data-xray-look-section="not_in_house"
    >
      <h2 class="xray-look-head">{{ t("xray.look.side.not_in_house") }}</h2>
      <p class="text-sm text-muted">
        {{ t("xray.look.side.not_in_house_text") }}
      </p>
      <article
        v-for="group in outside"
        :key="group.domain"
        class="rounded-xl border border-default bg-default px-4 pt-3"
      >
        <h3 class="text-sm font-semibold text-highlighted">{{ group.name }}</h3>
        <ul class="divide-y divide-default">
          <li v-for="row in group.rows" :key="row.key">
            <a
              :href="REPAIRS_PATH"
              class="xray-look-row"
              :data-came-from="row.key === cameFrom || undefined"
              data-xray-look-repair
              @click="openRepairs"
            >
              <span class="xray-look-row-icon" data-kind="repair">
                <UIcon :name="lookIcon(row)" />
              </span>
              <span class="min-w-0 flex-1">
                <b class="block text-sm font-semibold text-highlighted">
                  {{ row.name }}
                </b>
                <span
                  v-if="row.key === cameFrom"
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
      </article>
    </section>

    <p
      v-if="!nothing"
      class="rounded-lg border border-dashed border-default p-3 text-sm text-muted"
    >
      <b class="text-default">{{ t("xray.look.side.only_show") }}</b>
      {{ t("xray.look.side.only_show_text") }}
    </p>
  </div>
</template>
