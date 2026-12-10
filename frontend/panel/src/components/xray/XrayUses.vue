<script setup lang="ts">
/**
 * The What uses it lens on the whole home: the same house as Rooms, a
 * square per thing for how much it is used, and at the foot of each room
 * what uses something in it. Beside it, what is used the most, what is
 * found nowhere, and what I could not read. Or the same as a list.
 *
 * The counts are asked for here, and only here: Rooms never pays for
 * them. Followed live, see `composables/xray-uses.ts`.
 *
 * Opens readable, from the top: no text under 12 pixels at rest. What
 * does not fit is a pan away, and More below and More to the right say
 * how much. The legend and the zoom sit in a frame under the house, never
 * on a room.
 *
 * On a floor's page, the home is only that floor: its rooms, and beside
 * them what uses something on it. See `XrayUsesFloor.vue`.
 *
 * It only shows. Found nowhere is not the same as unused, so nothing here
 * leads to removing anything.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, shallowRef, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useReadablePane } from "../../composables/xray-readable";
import { useXrayUses } from "../../composables/xray-uses";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import type { DrawnArea, DrawnFloor, Home } from "../../xray";
import { layoutLook } from "../../xray-look-layout";
import { countOf, LOTS, readUses } from "../../xray-uses";
import { usesSizes } from "../../xray-uses-layout";
import { roomSentence } from "../../xray-uses-words";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayCrumb from "./XrayCrumb.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayUsesChips from "./XrayUsesChips.vue";
import XrayUsesList from "./XrayUsesList.vue";
import XrayUsesSide from "./XrayUsesSide.vue";
import XrayUsesTile from "./XrayUsesTile.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  view: XrayView;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();
const route = useRoute();
const { counts, problem, retrying, retry } = useXrayUses();

// On a floor: the way back to the whole home. The other lenses lead there
// too, but the ones with a floor page stay on it.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const onFloor = computed(() =>
  props.floor ? { away: "/xray", floor: true } : {},
);
// What uses something on this floor: its own count, never the rooms added
// up. A floor nothing uses has none.
const floorCount = computed(() =>
  props.floor && counts.value
    ? (countOf(counts.value.floors, props.floor.id) ?? {
        direct: 0,
        through: 0,
        kinds: {},
      })
    : undefined,
);

const language = computed(() => hass.value.language || "en");

const reading = computed(() =>
  counts.value ? readUses(props.home, props.overview, counts.value) : undefined,
);

/** What a tile says under its squares: what uses something in it. */
const sayOf = (area: DrawnArea): string | undefined => {
  const room = reading.value?.rooms.get(area.id);
  return room ? roomSentence(room, language.value, t) : undefined;
};

// How tall what each tile says is drawn, measured by the picture, the way
// Rooms does it: a sentence wraps, never cut off.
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
const picture = useTemplateRef<InstanceType<typeof XrayPicture>>("picture");
const readable = useReadablePane(pane, frame, SMALLEST_TEXT);

// A room with things in it gets the width for its chips, an empty one
// less, as in Rooms.
const hasDevices = (area: DrawnArea) => area.devices.length > 0;
const layout = computed(() =>
  reading.value
    ? layoutLook(
        props.home,
        usesSizes(said.value),
        readable.value.width || FIRST_WIDTH,
        hasDevices,
        sayOf,
      )
    : undefined,
);

const floorOf = (areaId: string) =>
  props.home.floors.find((floor) =>
    floor.areas.some((area) => area.id === areaId),
  )?.name;

// No room yet has no line of its own in the picture: a screen reader hears
// it with the corner.
const cornerLabel = computed(() =>
  reading.value
    ? [
        t("xray.corner.label", { count: props.home.noRoom.length }),
        roomSentence(reading.value.rooms.get(null)!, language.value, t),
      ].join(" ")
    : undefined,
);
</script>

<template>
  <div v-if="problem" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <!-- Rooms needs none of this: the way there stays. -->
    <XrayBar
      v-bind="onFloor"
      lens="who_uses"
      :view="view"
      class="px-3 pt-4 sm:px-8"
      @choose="emit('choose', $event)"
    />
    <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
  </div>

  <div
    v-else-if="!reading || !layout"
    class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    role="status"
    data-xray-loading
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
    <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
  </div>

  <div
    v-else-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-uses
  >
    <XrayUsesList
      :home="home"
      :reading="reading"
      :floor="floor"
      :floor-count="floorCount"
    >
      <template #bar>
        <XrayCrumb
          v-if="floor"
          :home="wholeHome"
          :steps="[{ name: floor.name }]"
        />
        <XrayBar
          v-bind="onFloor"
          lens="who_uses"
          :view="view"
          @choose="emit('choose', $event)"
        />
      </template>
    </XrayUsesList>
  </div>

  <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row" data-xray-uses>
    <div
      ref="pane"
      class="relative flex min-h-[85dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        lens="who_uses"
        ref="picture"
        class="min-w-0 flex-1"
        :home="home"
        v-model:said="said"
        :layout="layout"
        :heard-of="() => []"
        :corner-label="cornerLabel"
        :readable="readable"
      >
        <template #top>
          <div
            class="pointer-events-none absolute top-4 right-4 left-4"
            data-xray-over
          >
            <XrayBar
              v-bind="onFloor"
              lens="who_uses"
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
          </div>
        </template>

        <template #tile="{ tile }">
          <XrayUsesTile
            :tile="tile"
            :floor="floorOf(tile.area.id)"
            :reading="reading"
          />
        </template>

        <template #corner>
          <XrayUsesChips
            class="mt-3"
            :devices="home.noRoom"
            :reading="reading"
          />
        </template>
      </XrayPicture>

      <!-- Under the picture, never on it: at the cut, nothing on a room. -->
      <XrayPictureFrame
        ref="frame"
        class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
        data-xray-uses-frame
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
            :aria-label="t('xray.uses.legend.label')"
          >
            <li class="flex items-center gap-2">
              <span
                class="xray-uses-chip"
                data-use="used"
                data-sample
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.uses.legend.used_count", { count: reading.used }) }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-uses-chip"
                data-use="nowhere"
                data-sample
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{
                    t("xray.uses.legend.nowhere_count", {
                      count: reading.nowhere.length,
                    })
                  }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.uses.legend.nowhere_text")}`
                }}</span>
              </span>
            </li>
            <!-- A rule, not a count: said as a sentence, never bold. -->
            <li class="flex items-center gap-2" data-xray-legend-rule>
              <span
                class="xray-uses-chip"
                data-use="lots"
                data-sample
                aria-hidden="true"
              />
              <span>{{
                t("xray.uses.legend.lots_rule", { count: LOTS })
              }}</span>
            </li>
          </ul>
        </div>
      </XrayPictureFrame>
    </div>

    <XrayUsesSide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="reading"
      :floor="floor"
      :floor-count="floorCount"
    />
  </div>
</template>
