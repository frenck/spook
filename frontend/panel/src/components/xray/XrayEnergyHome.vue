<script setup lang="ts">
/**
 * The Energy lens on the whole home, drawn: the same house as Rooms, a
 * number per room with a thin bar for its share of the home, and beside it
 * what the home uses. Or the same as a list.
 *
 * Opens readable, from the top: no text under 12 pixels at rest. What
 * does not fit is a pan away, and More below and More to the right say
 * how much. The legend and the zoom sit in a frame under the house, never
 * on a room. A number read again changes what a tile says, never how tall
 * it is: the house stays where it is.
 *
 * Gets what it draws: the map of what measures, the states for Now, the
 * statistics for Today. Asks for nothing itself.
 */
import type { HassEntity } from "@spook/shared/hass";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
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
import { energyTileHeight } from "../../xray-energy-fit";
import { energyFloor } from "../../xray-energy-floor";
import { readEnergyHome, type EnergyWhen } from "../../xray-energy-home";
import { layoutLook } from "../../xray-look-layout";
import { amountOf, amountText, footSentence } from "../../xray-energy-words";
import XrayBar from "./XrayBar.vue";
import XrayCrumb from "./XrayCrumb.vue";
import XrayEnergyFloorSide from "./XrayEnergyFloorSide.vue";
import XrayEnergyList from "./XrayEnergyList.vue";
import XrayEnergySide from "./XrayEnergySide.vue";
import XrayEnergyTile from "./XrayEnergyTile.vue";
import XrayEnergyTotal from "./XrayEnergyTotal.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  energy: XrayEnergy;
  view: XrayView;
  when: EnergyWhen;
  states: Readonly<Record<string, HassEntity>>;
  /** When the states were read. */
  at: Date;
  today?: XrayEnergyToday;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();
const route = useRoute();
const language = computed(() => hass.value.language || "en");

const reading = computed(() =>
  readEnergyHome(
    props.home,
    props.overview,
    props.energy,
    props.when,
    props.states,
    props.today,
  ),
);

// Taller than the tiles of Rooms: a number, its bar and what it says, the
// squares, and a line at the foot. As tall as it takes to cut nothing.
const sizes = computed<Sizes>(() => ({
  tile: (area: DrawnArea, width: number) =>
    energyTileHeight(area, width, reading.value.rooms.get(area.id)!, {
      when: props.when,
      setUp: reading.value.setUp,
      language: language.value,
      t,
    }),
  corner: (count: number) => cornerHeight(count) + 40,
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
  props.floor ? energyFloor(reading.value, props.floor) : undefined,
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

const noRoom = computed(() => reading.value.rooms.get(null)!);
const noRoomAmount = computed(() =>
  noRoom.value.counted && noRoom.value.value !== null
    ? amountOf(noRoom.value.value, props.when, language.value)
    : undefined,
);
// What a screen reader hears for No room yet: its devices, its number and
// what its foot says, as a tile says it.
const noRoomLabel = computed(() => {
  const said = [t("xray.corner.label", { count: props.home.noRoom.length })];
  if (noRoomAmount.value && noRoom.value.value !== null) {
    const value = amountText(noRoom.value.value, props.when, language.value);
    said.push(
      noRoom.value.atLeast
        ? t("xray.energy.tile.label_at_least", { value })
        : t("xray.energy.tile.label_value", { value }),
    );
  }
  if (noRoomFoot.value) {
    said.push(noRoomFoot.value.text);
  }
  return said.join(" ");
});

const noRoomFoot = computed(() =>
  noRoom.value.counted ||
  noRoom.value.notCounted > 0 ||
  noRoom.value.notOnDashboard
    ? footSentence(noRoom.value, props.when, reading.value.setUp, t)
    : undefined,
);
</script>

<template>
  <div
    v-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-energy
    :data-xray-energy-showing="when"
  >
    <XrayEnergyList
      :reading="reading"
      :energy="energy"
      :at="at"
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
          <XrayEnergyWhen :when="when" class="xray-float overflow-x-auto" />
        </div>
      </template>
      <template v-if="floorTotal" #total>
        <XrayEnergyFloorSide :total="floorTotal" :shows="when" compact />
      </template>
      <template v-if="floorTotal" #side>
        <XrayEnergyFloorSide
          class="rounded-2xl border border-default bg-default lg:w-85 lg:shrink-0"
          :total="floorTotal"
          :shows="when"
          total-above
        />
      </template>
    </XrayEnergyList>
  </div>

  <div
    v-else
    class="flex min-h-0 flex-1 flex-col lg:flex-row"
    data-xray-energy
    :data-xray-energy-showing="when"
  >
    <!-- On a phone, what the home uses comes before the picture. -->
    <div
      class="border-b border-default bg-default p-4 lg:hidden"
      data-xray-energy-compact
    >
      <XrayEnergyFloorSide
        v-if="floorTotal"
        :total="floorTotal"
        :shows="when"
        compact
      />
      <XrayEnergyTotal v-else :reading="reading" :at="at" compact />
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
        :corner-label="noRoomLabel"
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
                :when="when"
                class="xray-float pointer-events-auto overflow-x-auto"
                @pointerdown.stop
                @wheel.stop
              />
            </div>
          </div>
        </template>

        <template #tile="{ tile }">
          <XrayEnergyTile
            :tile="tile"
            :floor="floorOf(tile.area.id)"
            :room="reading.rooms.get(tile.area.id)!"
            :when="when"
            :set-up="reading.setUp"
          />
        </template>

        <template #corner>
          <span
            v-if="noRoomAmount"
            class="xray-energy-amount mt-2"
            data-tile
            aria-hidden="true"
          >
            <small v-if="noRoom.atLeast" class="xray-energy-at-least">
              {{ t("xray.energy.at_least") }}
            </small>
            {{ noRoomAmount.number }}<small>{{ noRoomAmount.unit }}</small>
          </span>
          <span class="mt-2.5 flex flex-wrap gap-1.25" aria-hidden="true">
            <span
              v-for="device in home.noRoom"
              :key="device.id"
              class="xray-square"
              :data-measures="noRoom.measuring.has(device.id) || undefined"
              :data-missing="noRoom.missingDevices.has(device.id) || undefined"
            />
          </span>
          <span
            v-if="noRoomFoot"
            class="xray-energy-foot mt-1.5"
            :data-tone="noRoomFoot.tone"
            aria-hidden="true"
          >
            {{ noRoomFoot.text }}
          </span>
        </template>
      </XrayPicture>

      <!-- Under the picture, never on it: at the cut, nothing on a room. -->
      <XrayPictureFrame
        ref="frame"
        class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
        data-xray-energy-frame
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
            :aria-label="t('xray.energy.legend.label')"
          >
            <li v-if="reading.setUp" class="flex items-center gap-2">
              <span
                class="xray-energy-bar inline-block w-7.5"
                aria-hidden="true"
              >
                <span style="width: 60%" />
              </span>
              <b class="font-semibold text-(--xray-text)">
                {{ t(`xray.energy.legend.share_${when}`) }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span class="flex gap-1" aria-hidden="true">
                <span class="xray-square" data-measures />
                <span class="xray-square" />
              </span>
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.energy.legend.measures") }}
                </b>
                {{ t("xray.energy.legend.measures_text") }}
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
            <li
              v-if="reading.setUp && reading.atLeastShown"
              class="flex items-center gap-2"
              data-xray-energy-legend-at-least
            >
              <span
                class="xray-square"
                data-measures
                data-missing
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.energy.legend.at_least") }}
                </b>
                {{ t(`xray.energy.legend.at_least_${when}`) }}
              </span>
            </li>
          </ul>
        </div>
      </XrayPictureFrame>
    </div>

    <XrayEnergyFloorSide
      v-if="floorTotal"
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :total="floorTotal"
      :shows="when"
      total-above
    />
    <XrayEnergySide
      v-else
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="reading"
      :energy="energy"
      :at="at"
      total-above
    />
  </div>
</template>
