<script setup lang="ts">
/**
 * The Rooms lens on a home: the house as it is, every room with its
 * things, and beside it, in words, what the picture shows. Or the same
 * home as a list. The whole home's page draws it, and the page of one
 * floor gives it the home cut down to that floor (`XrayRoomsFloor.vue`).
 *
 * Gets what it draws, and asks for nothing itself. Which view, and which
 * mark the list shows, come from the page.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, shallowRef, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useReadablePane } from "../../composables/xray-readable";
import type { XrayView } from "../../composables/xray-view";
import {
  squaresSaid,
  type DrawnArea,
  type DrawnFloor,
  type Home,
} from "../../xray";
import type { ListMark } from "../../xray-list";
import { layoutLook } from "../../xray-look-layout";
import XrayBar from "./XrayBar.vue";
import XrayCrumb from "./XrayCrumb.vue";
import XrayList from "./XrayList.vue";
import XrayNoRoomHero from "./XrayNoRoomHero.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayRoomsLegend from "./XrayRoomsLegend.vue";
import XraySide from "./XraySide.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  view: XrayView;
  /** What the list shows only, from a count of the side. */
  mark?: ListMark;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();
const t = useStrings();
const route = useRoute();

// On a floor: the way back to the whole home. The other lenses lead there
// too, but the ones with a floor page stay on it.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const onFloor = computed(() =>
  props.floor ? { away: "/xray", floor: true } : {},
);

/**
 * What needs a look in an area, in words: what is not reachable first, then
 * the batteries. A screen reader hears all of it.
 */
const heardOf = (area: DrawnArea): string[] => {
  const heard: string[] = [];

  const [unreachable] = area.unreachable;
  if (unreachable) {
    heard.push(
      area.unreachable.length === 1
        ? t("xray.area.unreachable_one", { device: unreachable.name })
        : t("xray.area.unreachable_many", { count: area.unreachable.length }),
    );
  }

  const [low] = area.low;
  if (low && area.low.length > 1) {
    heard.push(t("xray.area.low_many", { count: area.low.length }));
  } else if (low) {
    heard.push(
      low.battery === null
        ? t("xray.area.low_one_no_level", { device: low.name })
        : t("xray.area.low_one", { device: low.name, level: low.battery }),
    );
  }

  return heard;
};

/** What a tile says under its squares: only the first, there is no room. */
const sayOf = (area: DrawnArea): string | undefined => heardOf(area)[0];

// How tall what each tile says is drawn, by area ID: the picture measures
// it, and the house is laid out again around it. Replaced only when a
// height changes.
const said = shallowRef<ReadonlyMap<string, number>>(new Map());

/** The smallest text in the house is 12 pixels: at rest, never smaller. */
const SMALLEST_TEXT = 12;
// As wide as the pane, so it reads down, never across. Until the pane is
// measured, about a desktop's.
const FIRST_WIDTH = 1000;

const pane = useTemplateRef<HTMLElement>("pane");
const framed = useTemplateRef<InstanceType<typeof XrayPictureFrame>>("frame");
// The frame's own element: the picture gets the room above it.
const frame = computed(
  () => (framed.value?.$el as HTMLElement | undefined) ?? null,
);
const drawn = useTemplateRef<InstanceType<typeof XrayPicture>>("drawn");
const readable = useReadablePane(pane, frame, SMALLEST_TEXT);

// A room with things in it gets the width for its squares, an empty one
// less.
const hasDevices = (area: DrawnArea) => area.devices.length > 0;
const layout = computed(() =>
  layoutLook(
    props.home,
    squaresSaid(said.value),
    readable.value.width || FIRST_WIDTH,
    hasDevices,
    sayOf,
    { outsideBeside: true, outsideCaptions: !props.floor },
  ),
);

// The list, for the page: a home without rooms that leaves its marked
// list keeps the focus there.
const listPane = useTemplateRef<HTMLElement>("listPane");
defineExpose({ listPane });
</script>

<template>
  <div
    v-if="view === 'list'"
    ref="listPane"
    class="min-h-0 flex-1 overflow-y-auto"
  >
    <XrayNoRoomHero view="list" :home="home" :overview="overview">
      <XrayList
        :home="home"
        :overview="overview"
        :mark="mark"
        :floor="floor !== undefined"
      >
        <template #views>
          <XrayCrumb
            v-if="floor"
            :home="wholeHome"
            :steps="[{ name: floor.name }]"
          />
          <XrayBar
            v-bind="onFloor"
            lens="rooms"
            :view="view"
            @choose="emit('choose', $event)"
          />
        </template>
      </XrayList>
    </XrayNoRoomHero>
  </div>

  <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
    <XrayNoRoomHero
      class="lg:min-h-0 lg:min-w-0 lg:flex-1"
      view="picture"
      :home="home"
      :overview="overview"
    >
      <div
        ref="pane"
        class="relative flex min-h-[85dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
      >
        <XrayPicture
          :lens="'rooms'"
          ref="drawn"
          class="min-w-0 flex-1"
          :home="home"
          v-model:said="said"
          :layout="layout"
          :heard-of="heardOf"
          :readable="readable"
        >
          <template #top>
            <div
              class="pointer-events-none absolute top-4 right-4 left-4"
              data-xray-over
            >
              <XrayBar
                v-bind="onFloor"
                lens="rooms"
                :view="view"
                floating
                @choose="emit('choose', $event)"
              >
                <template v-if="floor" #crumb>
                  <XrayCrumb
                    class="xray-float pointer-events-auto min-h-11 px-3.5 py-1.5 max-sm:py-0"
                    :home="wholeHome"
                    :steps="[{ name: floor.name }]"
                  />
                </template>
                <!--
                  The root needs no crumb: one step says nothing the lenses
                  do not. Only a screen reader still hears where it is, so
                  the bar measures nothing for it and keeps one row.
                -->
                <template v-else #crumb>
                  <h2 class="sr-only" data-xray-whole-home>
                    {{ t("xray.whole_home") }}
                  </h2>
                </template>
              </XrayBar>
            </div>
          </template>
        </XrayPicture>
        <!-- Under the picture, never on it: at the cut, nothing on a room. -->
        <XrayPictureFrame
          ref="frame"
          class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
          data-xray-rooms-frame
          :picture="drawn"
          :handlers="drawn?.handlers"
          zoom="shrink-0"
        >
          <div class="flex min-w-0 flex-1 flex-wrap items-end gap-2">
            <UButton
              v-if="(drawn?.belowCount ?? 0) > 0"
              class="xray-float shrink-0"
              icon="i-mdi-chevron-down"
              color="neutral"
              variant="ghost"
              data-xray-picture-more-below
              @click="drawn?.showNext()"
            >
              {{ t("xray.look.more_below", { count: drawn?.belowCount ?? 0 }) }}
            </UButton>
            <UButton
              v-if="(drawn?.rightCount ?? 0) > 0"
              class="xray-float shrink-0"
              icon="i-mdi-chevron-right"
              color="neutral"
              variant="ghost"
              data-xray-picture-more-right
              @click="drawn?.showRight()"
            >
              {{ t("xray.look.more_right", { count: drawn?.rightCount ?? 0 }) }}
            </UButton>
            <XrayRoomsLegend class="min-w-0" />
          </div>
        </XrayPictureFrame>
      </div>
    </XrayNoRoomHero>
    <XraySide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :home="home"
      :floor-id="floor?.id"
    />
  </div>
</template>
