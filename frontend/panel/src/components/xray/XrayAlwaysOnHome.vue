<script setup lang="ts">
/**
 * Always on, drawn: the same house as Rooms, per room what it never goes
 * below with a thin bar for its share of the home, and beside it the home
 * and its devices. Or the same as a list.
 *
 * Opens readable, from the top: no text under 12 pixels at rest. What
 * does not fit is a pan away, and More below and More to the right say
 * how much. The legend and the zoom sit in a frame under the house, never
 * on a room.
 *
 * Gets what it draws: the map of what measures, and what is always on.
 * Asks for nothing itself.
 */
import type { XrayAlwaysOn } from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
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
import { readAlwaysOnHome } from "../../xray-always-on";
import { homeParts, roomWords } from "../../xray-always-on-words";
import {
  alwaysOnCornerLineHeight,
  alwaysOnTileHeight,
} from "../../xray-energy-fit";
import { alwaysOnFloor } from "../../xray-energy-floor";
import { layoutLook } from "../../xray-look-layout";
import XrayAlwaysOnList from "./XrayAlwaysOnList.vue";
import XrayAlwaysOnSide from "./XrayAlwaysOnSide.vue";
import XrayAlwaysOnTile from "./XrayAlwaysOnTile.vue";
import XrayAlwaysOnTotal from "./XrayAlwaysOnTotal.vue";
import XrayBar from "./XrayBar.vue";
import XrayCrumb from "./XrayCrumb.vue";
import XrayEnergyFloorSide from "./XrayEnergyFloorSide.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  energy: XrayEnergy;
  view: XrayView;
  alwaysOn: XrayAlwaysOn;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{
  choose: [view: XrayView];
}>();

const t = useStrings();
const hass = useHass();
const route = useRoute();
const language = computed(() => hass.value.language || "en");

const reading = computed(() =>
  readAlwaysOnHome(props.home, props.overview, props.energy, props.alwaysOn),
);
const parts = computed(() => homeParts(reading.value, props.energy.sources, t));

const wordsOf = (id: string | null, name: string) =>
  roomWords(
    reading.value.rooms.get(id)!,
    name,
    reading.value.setUp,
    language.value,
    t,
  );

const noRoom = computed(() => reading.value.rooms.get(null)!);
const noRoomWords = computed(() =>
  wordsOf(null, t("xray.corner.label", { count: props.home.noRoom.length })),
);

// The corner draws no kWh a day, the tiles do. Only a number with a part
// missing gets its line there: without it, the number reads as whole.
const noRoomLine = computed(() =>
  noRoomWords.value.amount && noRoom.value.partMissing
    ? noRoomWords.value.line
    : undefined,
);

// As tall as it takes to cut nothing, like the tiles of Now and Today.
const sizes = computed<Sizes>(() => ({
  tile: (area: DrawnArea, width: number) => {
    const room = reading.value.rooms.get(area.id)!;
    const words = wordsOf(area.id, area.name);
    return alwaysOnTileHeight(area, width, {
      amount: words.amount !== undefined,
      line: words.line,
      foot: words.foot.text,
      devices: room.room.devices,
      language: language.value,
    });
  },
  corner: (count: number) =>
    cornerHeight(count) + 40 + alwaysOnCornerLineHeight(noRoomLine.value),
}));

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
const picture = useTemplateRef<InstanceType<typeof XrayPicture>>("picture");
const readable = useReadablePane(pane, frame, SMALLEST_TEXT);

// A room with things in it gets the width for its squares, an empty one
// less, as in Rooms.
const hasDevices = (area: DrawnArea) => area.devices.length > 0;
const layout = computed(() =>
  layoutLook(
    props.home,
    sizes.value,
    readable.value.width || FIRST_WIDTH,
    hasDevices,
    undefined,
    { outsideBeside: true, outsideCaptions: !props.floor },
  ),
);

// On a floor: what its rooms add up to, and the way back to the whole
// home. The other lenses lead there too, but the ones with a floor page.
const floorTotal = computed(() =>
  props.floor ? alwaysOnFloor(reading.value, props.floor) : undefined,
);
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const onFloor = computed(() =>
  props.floor ? { away: "/xray", floor: true } : {},
);

const floorOf = (areaId: string) =>
  props.home.floors.find((floor) =>
    floor.areas.some((area) => area.id === areaId),
  )?.name;
</script>

<template>
  <div
    v-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-always-on
  >
    <XrayAlwaysOnList
      :reading="reading"
      :parts="parts"
      :floor="floor !== undefined"
    >
      <template #bar>
        <XrayCrumb
          v-if="floor"
          :home="wholeHome"
          :steps="[{ name: floor.name }]"
        />
        <XrayBar
          v-bind="onFloor"
          lens="energy"
          :view="view"
          @choose="emit('choose', $event)"
        />
        <!-- On a phone the switch sits in the card above the rooms. -->
        <div class="flex max-lg:hidden">
          <XrayEnergyWhen when="always_on" class="xray-float overflow-x-auto" />
        </div>
      </template>
      <template v-if="floorTotal" #total>
        <XrayEnergyFloorSide :total="floorTotal" shows="always_on" compact />
      </template>
      <template v-if="floorTotal" #side>
        <XrayEnergyFloorSide
          class="rounded-2xl border border-default bg-default lg:w-85 lg:shrink-0"
          :total="floorTotal"
          shows="always_on"
          total-above
        />
      </template>
    </XrayAlwaysOnList>
  </div>

  <div
    v-else
    class="flex min-h-0 flex-1 flex-col lg:flex-row"
    data-xray-always-on
  >
    <!-- On a phone, what the home never goes below comes before the picture. -->
    <div class="border-b border-default bg-default p-4 lg:hidden">
      <XrayEnergyFloorSide
        v-if="floorTotal"
        :total="floorTotal"
        shows="always_on"
        compact
      />
      <XrayAlwaysOnTotal v-else :reading="reading" :parts="parts" compact />
    </div>

    <!-- Less than the 85% of Problems: on a phone the card above takes some, and the frame stays in view. -->
    <div
      ref="pane"
      class="relative flex min-h-[80dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        lens="energy"
        ref="picture"
        class="min-w-0 flex-1"
        :home="home"
        :layout="layout"
        :heard-of="() => []"
        :corner-label="noRoomWords.label"
        :readable="readable"
      >
        <template #top>
          <!-- One column, so the switch moves down when the bar wraps on a phone. -->
          <div
            class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col gap-2"
            data-xray-over
          >
            <XrayBar
              v-bind="onFloor"
              lens="energy"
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
              <!-- The root needs no crumb, as in Rooms: only a screen reader hears it. -->
              <template v-else #crumb>
                <h2 class="sr-only" data-xray-whole-home>
                  {{ t("xray.whole_home") }}
                </h2>
              </template>
            </XrayBar>
            <div class="flex">
              <XrayEnergyWhen
                when="always_on"
                class="xray-float pointer-events-auto overflow-x-auto"
                @pointerdown.stop
                @wheel.stop
              />
            </div>
          </div>
        </template>

        <template #tile="{ tile }">
          <XrayAlwaysOnTile
            :tile="tile"
            :floor="floorOf(tile.area.id)"
            :room="reading.rooms.get(tile.area.id)!"
            :set-up="reading.setUp"
          />
        </template>

        <template #corner>
          <span
            v-if="noRoomWords.amount"
            class="xray-energy-amount mt-2"
            data-tile
            data-always
            aria-hidden="true"
          >
            {{ noRoomWords.amount.number
            }}<small>{{ noRoomWords.amount.unit }}</small>
          </span>
          <span
            v-if="noRoomLine"
            class="xray-energy-share mt-1.5"
            aria-hidden="true"
            data-xray-always-on-line
          >
            {{ noRoomLine }}
          </span>
          <span class="mt-2.5 flex flex-wrap gap-1.25" aria-hidden="true">
            <span
              v-for="device in home.noRoom"
              :key="device.id"
              class="xray-square"
              :data-measures="noRoom.room.measuring.has(device.id) || undefined"
              :data-missing="noRoom.cannotTell.has(device.id) || undefined"
            />
          </span>
          <span
            v-if="noRoom.room.counted || noRoom.room.notCounted > 0"
            class="xray-energy-foot mt-1.5"
            :data-tone="noRoomWords.foot.tone"
            aria-hidden="true"
          >
            {{ noRoomWords.foot.text }}
          </span>
        </template>
      </XrayPicture>

      <!-- Under the picture, never on it: at the cut, nothing on a room. -->
      <XrayPictureFrame
        ref="frame"
        class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
        data-xray-always-on-frame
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
          <ul
            class="xray-float flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-2.5 max-sm:py-2 max-sm:text-xs font-medium text-(--xray-muted)"
            :aria-label="t('xray.energy.always_on.legend.label')"
          >
            <li class="flex items-center gap-2">
              <span
                class="xray-energy-bar inline-block w-7.5"
                data-always
                aria-hidden="true"
              >
                <span style="width: 100%" />
              </span>
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.energy.always_on.legend.share") }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.energy.always_on.legend.share_text")}`
                }}</span>
              </span>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="inline-block h-3.5 w-5 rounded-[4px] border border-dashed border-(--xray-border-2)"
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.energy.tile.nothing") }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-square"
                data-measures
                data-missing
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.energy.always_on.legend.cannot_tell") }}
              </b>
            </li>
          </ul>
        </div>
      </XrayPictureFrame>
    </div>

    <XrayEnergyFloorSide
      v-if="floorTotal"
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :total="floorTotal"
      shows="always_on"
      total-above
    />
    <XrayAlwaysOnSide
      v-else
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="reading"
      :parts="parts"
      total-above
    />
  </div>
</template>
