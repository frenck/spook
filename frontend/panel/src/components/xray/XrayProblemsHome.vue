<script setup lang="ts">
/**
 * The Problems lens on the whole home, or on one floor, drawn: the same house as Rooms,
 * every room with what wants a look in it, a room where nothing does
 * faded. A repair on a floor itself sits beside the floor's name, in none
 * of its rooms. Beside it, in words, the same by why. Or as a list, room
 * by room.
 *
 * Opens readable, from the top: no text under 12 pixels at rest. What
 * does not fit is a pan away, and More below and More to the right say
 * how much. The legend and the zoom sit in a frame under the house, never
 * on a room.
 *
 * Gets what it draws. Asks for nothing itself: the filter only changes
 * what is drawn. A floor's page gives it the home cut down to that floor,
 * and what wants a look on it (`XrayProblemsFloor.vue`).
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { XrayProblems } from "@spook/shared/websocket/xray-problems";
import { computed, nextTick, ref, toRef, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useFromRepair } from "../../composables/xray-from-repair";
import { keptQuery } from "../../composables/xray-lens";
import { useStrings } from "../../composables/strings";
import { useReadablePane } from "../../composables/xray-readable";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import {
  cornerHeight,
  type DrawnArea,
  type DrawnFloor,
  type Home,
  type Sizes,
} from "../../xray";
import { layoutLook } from "../../xray-look-layout";
import { momentWords } from "../../xray-focus-words";
import {
  cameFromFirst,
  filterCount,
  filterLook,
  floorRepairs,
  sharesAFloor,
  LOOK_FILTERS,
  lookCornerFoot,
  lookIcon,
  lookTileHeight,
  onlyOtherProblems,
  readLook,
  shownBy,
  type LookFilter,
} from "../../xray-problems";
import XrayBar from "./XrayBar.vue";
import XrayCrumb from "./XrayCrumb.vue";
import XrayFromRepair from "./XrayFromRepair.vue";
import XrayFromRepairSide from "./XrayFromRepairSide.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayProblemsFilter from "./XrayProblemsFilter.vue";
import XrayProblemsLegend from "./XrayProblemsLegend.vue";
import XrayProblemsList from "./XrayProblemsList.vue";
import XrayProblemsSide from "./XrayProblemsSide.vue";
import XrayProblemsTile from "./XrayProblemsTile.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  problems: XrayProblems;
  view: XrayView;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();
const route = useRoute();
const router = useRouter();

// The filter is in the address, so "Show in X-ray" can open on the repairs
// and a link keeps what it showed. It follows the address too, so back and
// forward bring the filter with them. Anything else there reads as all.
const filterOf = (value: unknown): LookFilter =>
  LOOK_FILTERS.find((each) => each === value) ?? "all";
const filter = ref<LookFilter>(filterOf(route.query.filter));
watch(
  () => filterOf(route.query.filter),
  (inAddress) => {
    filter.value = inAddress;
  },
);
watch(filter, (chosen) => {
  if (chosen === filterOf(route.query.filter)) {
    return;
  }
  const query = {
    ...route.query,
    filter: chosen === "all" ? undefined : chosen,
  };
  void router.replace({ query });
});

// A filter with nothing of its kind here shows All instead, and the address
// says so: a chip that is pressed but cannot be pressed helps nobody. From
// a link to a kind this page has none of, and live, when the last one of
// the kind goes. Focus on its chip moves to All. When the last problem of
// all goes, the chips go with it: see below.
//
// One from the address says so, once: the link asked for something this
// page does not show. One that runs out while you watch does not: you saw
// it go. A chip pressed, or a kind that is here, puts it away.
const fellBack = ref(false);
let toldFellBack = false;
watch(
  () => [filter.value, filterCount(props.problems.counts, filter.value)],
  ([chosen, count], before) => {
    // A kind that is here, by a chip or by the address: all is no longer
    // what shows.
    if (chosen !== "all" && count !== 0) {
      fellBack.value = false;
    }
    if (chosen === "all" || count !== 0) {
      return;
    }

    const fromTheAddress = before === undefined || before[0] !== chosen;
    if (fromTheAddress && !toldFellBack) {
      fellBack.value = true;
      toldFellBack = true;
    }

    const focused = document.activeElement;
    const chip =
      focused instanceof HTMLElement &&
      focused.dataset.xrayLookFilterChip === chosen
        ? focused
        : undefined;
    filter.value = "all";
    if (chip) {
      void nextTick(() =>
        chip.parentElement
          ?.querySelector<HTMLElement>('[data-xray-look-filter-chip="all"]')
          ?.focus(),
      );
    }
  },
  { immediate: true },
);

// On a floor: the way back to the whole home. Every lens has a floor
// page, so the lenses stay on it.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const onFloor = computed(() =>
  props.floor ? { away: "/xray", floor: true } : {},
);

// The list groups by the floors of the overview. On a floor's page only
// this floor: a repair on two floors would otherwise be listed under the
// other one too. Names still come from the whole overview.
const listOverview = computed(() =>
  props.floor
    ? {
        ...props.overview,
        floors: props.overview.floors.filter(
          (each) => each.id === props.floor?.id,
        ),
      }
    : props.overview,
);

// Opened from a repair: which one, read from the answer already here.
const { key: fromKey, repair: fromRepair } = useFromRepair(
  toRef(props, "problems"),
);
const cameFrom = computed(() => (fromRepair.value ? fromKey.value : null));

const when = (at: string) => momentWords(at, hass.value);
// The repair it was opened from first, before the tiles are measured: the
// tile is sized for the lines it shows.
const everything = computed(() =>
  cameFromFirst(readLook(props.problems, hass.value, when, t), cameFrom.value),
);
const rooms = computed(() => filterLook(everything.value, filter.value));
// The repairs on a floor itself, and those the filter shows.
const allOnFloors = computed(() => floorRepairs(props.problems));
const onFloors = computed(() =>
  filter.value === "all" || filter.value === "repairs"
    ? allOnFloors.value
    : new Map<string, string[]>(),
);
const noRoom = computed(() => rooms.value.get(null));
// All fine only when the filter hid nothing: never calm by leaving out.
const noRoomFine = computed(
  () => !noRoom.value?.items.length && !noRoom.value?.hidden,
);
// Only what the filter left out: faded like a room, and it says so.
const noRoomOther = computed(() => onlyOtherProblems(noRoom.value));

/** The mark of a device in no room yet, when the filter shows it. */
const noRoomMark = (id: string) => {
  const mark = props.problems.devices[id]?.mark;
  return mark && shownBy(filter.value, mark) ? mark : undefined;
};

// Taller than the tiles of Rooms: a line for each thing that wants a look,
// as tall as it takes to cut nothing. Laid out for everything, so a filter
// fades what it leaves out and the house stays where it is.
const wantsALook = (area: DrawnArea) =>
  (everything.value.get(area.id)?.items.length ?? 0) > 0;
// Every filter shows the first lines of what it keeps: the tile is as tall
// as the tallest of those, so no filter cuts one off.
const filtered = computed(() =>
  LOOK_FILTERS.map((each) => filterLook(everything.value, each)),
);
const sizes = computed<Sizes>(() => ({
  tile: (area: DrawnArea, width: number) =>
    Math.max(
      ...filtered.value.map((rooms) =>
        lookTileHeight(area, width, rooms.get(area.id), t),
      ),
    ),
  // The same for No room yet: its foot as tall as the longest it says.
  corner: (count: number) =>
    cornerHeight(count) +
    Math.max(
      ...filtered.value.map((rooms) => lookCornerFoot(rooms.get(null), t)),
    ),
}));

// As wide as the pane, so it reads down, never across. Until the pane is
// measured, about a desktop's.
const FIRST_WIDTH = 1000;

const floorOf = (areaId: string) =>
  props.home.floors.find((floor) =>
    floor.areas.some((area) => area.id === areaId),
  )?.name;

const railNote = (floor: DrawnFloor) => {
  const count = onFloors.value.get(floor.id)?.length ?? 0;
  return count > 0
    ? {
        text: t("xray.look.floor_repairs", { count }),
        icon: lookIcon({ kind: "repair", spook: false }),
      }
    : undefined;
};

const noRoomLabel = computed(() =>
  [
    t("xray.corner.label", { count: props.home.noRoom.length }),
    ...(noRoom.value?.items ?? []).map(
      (item) => `${item.name}: ${item.reason}.`,
    ),
    ...(noRoom.value?.hidden
      ? [`${t("xray.look.tile.other", { count: noRoom.value.hidden })}.`]
      : []),
  ].join(" "),
);

/** The smallest text in the house is 12 pixels: at rest, never smaller. */
const SMALLEST_TEXT = 12;

const pane = useTemplateRef<HTMLElement>("pane");
const framed = useTemplateRef<InstanceType<typeof XrayPictureFrame>>("frame");
// The frame's own element: the picture gets the room above it.
const frame = computed(
  () => (framed.value?.$el as HTMLElement | undefined) ?? null,
);
const picture = useTemplateRef<InstanceType<typeof XrayPicture>>("picture");
const readable = useReadablePane(pane, frame, SMALLEST_TEXT);
const layout = computed(() =>
  layoutLook(
    props.home,
    sizes.value,
    readable.value.width || FIRST_WIDTH,
    wantsALook,
    undefined,
    {
      outsideBeside: true,
      outsideCaptions: !props.floor,
      // Room for the note whatever the filter shows, like the tiles: a
      // filter fades, it never moves what is outside.
      floorNote: (floor) => (allOnFloors.value.get(floor.id)?.length ?? 0) > 0,
    },
  ),
);

// On a floor, whether its count shares a repair with another floor: only
// then do the floors not add up to the home, and the page says so.
const apart = computed(
  () =>
    props.floor !== undefined &&
    sharesAFloor(props.problems, props.overview, props.floor.id),
);

// Nothing wants a look: four zeros say nothing the side does not.
const nothing = computed(
  () =>
    props.problems.counts.devices === 0 && props.problems.counts.repairs === 0,
);

// When the last problem of all goes, the chips go with it. Focus on one of
// them moves to the Problems lens in the bar: pressed, and where this page
// still is. Not to the page itself: a keyboard would start all over.
watch(nothing, (now) => {
  const focused = document.activeElement;
  if (
    !now ||
    !(focused instanceof HTMLElement) ||
    focused.dataset.xrayLookFilterChip === undefined
  ) {
    return;
  }

  void nextTick(() =>
    document
      .querySelector<HTMLElement>(
        '[data-xray-lens="problems"][aria-current="page"]',
      )
      ?.focus(),
  );
});
</script>

<template>
  <div
    v-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-look
  >
    <div class="mx-auto flex max-w-180 flex-col gap-4 px-3 py-4 sm:px-8">
      <XrayCrumb
        v-if="floor"
        :home="wholeHome"
        :steps="[{ name: floor.name }]"
      />
      <XrayBar
        v-bind="onFloor"
        lens="problems"
        :view="view"
        @choose="emit('choose', $event)"
      />
      <XrayFromRepair v-if="fromRepair" :repair="fromRepair" />
      <XrayFromRepairSide v-if="fromRepair" :repair="fromRepair" />
      <div v-if="!nothing" class="flex">
        <XrayProblemsFilter
          v-model="filter"
          :problems="problems"
          class="xray-float"
          @click="fellBack = false"
        />
      </div>
      <p
        v-if="fellBack && !nothing"
        role="status"
        class="text-sm text-muted"
        data-xray-look-filter-fell-back
      >
        {{ t("xray.look.filter.fell_back") }}
      </p>
      <p
        v-if="apart && !nothing"
        class="text-sm text-muted"
        data-xray-look-apart
      >
        {{ t("xray.look.floor.apart") }}
      </p>
      <XrayProblemsList
        :problems="problems"
        :overview="listOverview"
        :rooms="rooms"
        :filter="filter"
        :came-from="cameFrom"
      />
    </div>
  </div>

  <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row" data-xray-look>
    <div
      ref="pane"
      class="relative flex min-h-[85dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        ref="picture"
        lens="problems"
        class="min-w-0 flex-1"
        :home="home"
        :layout="layout"
        :heard-of="() => []"
        :corner-label="noRoomLabel"
        :corner-fine="noRoomFine || noRoomOther"
        :rail-note="railNote"
        :readable="readable"
      >
        <template #top>
          <div
            class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col items-start gap-2"
            data-xray-over
          >
            <XrayBar
              v-bind="onFloor"
              lens="problems"
              :view="view"
              floating
              class="self-stretch"
              @choose="emit('choose', $event)"
            >
              <template v-if="floor" #crumb>
                <XrayCrumb
                  class="xray-float pointer-events-auto min-h-11 px-3.5 py-1.5 max-sm:py-0"
                  :home="wholeHome"
                  :steps="[{ name: floor.name }]"
                />
              </template>
              <!-- The root needs no crumb, as in Rooms: only a screen reader hears it. -->
              <template v-else #crumb>
                <h2 class="sr-only" data-xray-whole-home>
                  {{ t("xray.whole_home") }}
                </h2>
              </template>
            </XrayBar>
            <XrayFromRepair
              v-if="fromRepair"
              :repair="fromRepair"
              class="pointer-events-auto"
              @pointerdown.stop
              @wheel.stop
            />
            <XrayProblemsFilter
              v-if="!nothing"
              v-model="filter"
              :problems="problems"
              class="xray-float pointer-events-auto max-w-full"
              @pointerdown.stop
              @wheel.stop
              @click="fellBack = false"
            />
            <p
              v-if="fellBack && !nothing"
              role="status"
              class="xray-float pointer-events-auto max-w-full px-3.5 py-1.5 text-sm"
              data-xray-look-filter-fell-back
              @pointerdown.stop
              @wheel.stop
            >
              {{ t("xray.look.filter.fell_back") }}
            </p>
          </div>
        </template>

        <template #tile="{ tile, beyond }">
          <XrayProblemsTile
            :tile="tile"
            :floor="floorOf(tile.area.id)"
            :room="rooms.get(tile.area.id)"
            :beyond="beyond"
            :came-from="cameFrom"
          />
        </template>

        <!-- Marked by what Problems says of each, never by Rooms' marks. -->
        <template #corner>
          <span class="mt-2.5 flex flex-wrap gap-1.25" aria-hidden="true">
            <span
              v-for="device in home.noRoom"
              :key="device.id"
              class="xray-square"
              :data-mark="noRoomMark(device.id)"
            />
          </span>
        </template>

        <!-- Giving a room is Rooms' task: here it says what wants a look. -->
        <template #corner-foot>
          <span
            v-if="noRoom?.items.length || noRoomFine || noRoomOther"
            class="mt-auto pt-2 text-xs leading-[15px]"
            :class="
              noRoom?.items.length
                ? 'font-semibold text-(--xray-text)'
                : 'text-(--xray-dimmed)'
            "
            aria-hidden="true"
            data-xray-look-corner
          >
            {{
              noRoom?.items.length
                ? t("xray.look.corner", { count: noRoom.items.length })
                : noRoomOther
                  ? t("xray.look.tile.other", { count: noRoom?.hidden ?? 0 })
                  : t("xray.look.tile.all_fine")
            }}
          </span>
        </template>
      </XrayPicture>

      <!-- Under the picture, never on it: at the cut, nothing on a room. -->
      <XrayPictureFrame
        ref="frame"
        class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
        data-xray-look-frame
        :picture="picture"
        :handlers="picture?.handlers"
        zoom="shrink-0"
      >
        <div class="flex min-w-0 flex-1 flex-wrap items-end gap-2">
          <UButton
            v-if="(picture?.belowCount ?? 0) > 0"
            class="xray-float shrink-0"
            icon="i-mdi-chevron-down"
            color="neutral"
            variant="ghost"
            data-xray-picture-more-below
            @click="picture?.showNext()"
          >
            {{ t("xray.look.more_below", { count: picture?.belowCount ?? 0 }) }}
          </UButton>
          <UButton
            v-if="(picture?.rightCount ?? 0) > 0"
            class="xray-float shrink-0"
            icon="i-mdi-chevron-right"
            color="neutral"
            variant="ghost"
            data-xray-picture-more-right
            @click="picture?.showRight()"
          >
            {{ t("xray.look.more_right", { count: picture?.rightCount ?? 0 }) }}
          </UButton>
          <!-- On a phone the side under the picture shows it: the house keeps the room. -->
          <XrayProblemsLegend
            class="min-w-0 max-md:hidden"
            :filtered="filter !== 'all'"
          />
        </div>
      </XrayPictureFrame>
    </div>

    <XrayProblemsSide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :problems="problems"
      :overview="overview"
      :filter="filter"
      :from-repair="fromRepair"
      :floor="floor !== undefined"
      :apart="apart"
    >
      <template #legend>
        <XrayProblemsLegend class="md:hidden" :filtered="filter !== 'all'" />
      </template>
    </XrayProblemsSide>
  </div>
</template>
