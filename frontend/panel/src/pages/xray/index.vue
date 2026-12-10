<script setup lang="ts">
/**
 * X-ray: the whole home in one picture. Its floors and areas, a square for
 * every physical thing, and beside it, in words, what the picture shows.
 *
 * Or the same home as a list, in words: floors, areas, devices. Which one
 * is in the address, so a link opens the view it was made in.
 *
 * Through a lens: Rooms, the home as it is, What uses it, what uses each
 * thing, Problems, what wants a look, Connections, how each device reaches
 * Home Assistant, or Energy, what the home uses. The lens is in the address
 * too.
 *
 * Followed live: every change in the home asks for the whole overview again,
 * and the picture is drawn from it. The same home draws the same picture.
 */
import { computed, nextTick, shallowRef, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import XrayBar from "../../components/xray/XrayBar.vue";
import XrayConnections from "../../components/xray/XrayConnections.vue";
import XrayEnergy from "../../components/xray/XrayEnergy.vue";
import XrayProblems from "../../components/xray/XrayProblems.vue";
import XrayUses from "../../components/xray/XrayUses.vue";
import XrayList from "../../components/xray/XrayList.vue";
import XrayNoRoomHero from "../../components/xray/XrayNoRoomHero.vue";
import XrayPicture from "../../components/xray/XrayPicture.vue";
import XrayPictureFrame from "../../components/xray/XrayPictureFrame.vue";
import XrayProblem from "../../components/xray/XrayProblem.vue";
import XrayRoomsLegend from "../../components/xray/XrayRoomsLegend.vue";
import XraySide from "../../components/xray/XraySide.vue";
import SpookGhost from "../../components/SpookGhost.vue";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { keptQuery, useXrayLens } from "../../composables/xray-lens";
import { useReadablePane } from "../../composables/xray-readable";
import { useXrayView } from "../../composables/xray-view";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { readHome, squaresSaid, type DrawnArea } from "../../xray";
import { isListMark } from "../../xray-list";
import { layoutLook } from "../../xray-look-layout";

const t = useStrings();
const route = useRoute();
const router = useRouter();
const hass = useHass();
const { overview, problem, retrying, retry } = useXrayOverview();
const { view, remember } = useXrayView();
const lens = useXrayLens();

// Where areas are made, in Home Assistant.
const AREAS_PATH = "/config/areas/dashboard";

const home = computed(() =>
  overview.value ? readHome(overview.value) : undefined,
);

// The list shows only what a count of the side led to, by `mark` in the
// address: for this visit, never as the remembered view. A mark the list
// does not know, or one nothing has any more, reads as none and leaves the
// address, so a reload or a shared link does not carry it along.
const mark = computed(() => {
  const asked = route.query.mark;
  return isListMark(asked) && (home.value?.off ?? 0) > 0 ? asked : undefined;
});
watch(
  [() => route.query.mark, home],
  () => {
    if (route.query.mark === undefined || !home.value || mark.value) {
      return;
    }
    const query = Object.fromEntries(
      Object.entries(route.query).filter(([key]) => key !== "mark"),
    );
    void router.replace({ query });
  },
  { immediate: true },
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
  home.value
    ? layoutLook(
        home.value,
        squaresSaid(said.value),
        readable.value.width || FIRST_WIDTH,
        hasDevices,
        sayOf,
      )
    : undefined,
);

// Without a single area, there is no picture to draw yet. The Energy, Who
// uses it and Problems lenses still have something to say about the whole
// home, and so does a marked list: its devices without a room are there.
const empty = computed(
  () =>
    home.value &&
    home.value.counts.areas === 0 &&
    !mark.value &&
    lens.value !== "energy" &&
    lens.value !== "who_uses" &&
    lens.value !== "problems",
);

// A home without rooms that leaves its marked list shows the setup again:
// the list and its focus went with it. Never lost to the page, the title
// of the setup holds the focus, when the list had it.
const listPane = useTemplateRef<HTMLElement>("listPane");
const emptyTitle = useTemplateRef<HTMLElement>("emptyTitle");
watch(empty, async (now, before) => {
  // Before the setup is drawn: the list going still has the focus.
  const heldByList = listPane.value?.contains(document.activeElement) ?? false;
  if (!now || before !== false || !heldByList) {
    return;
  }
  await nextTick();
  const lost =
    document.activeElement === null || document.activeElement === document.body;
  if (lost) {
    emptyTitle.value?.focus();
  }
});

const openAreas = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(AREAS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <div class="xray flex min-h-0 flex-1 flex-col" data-xray-page>
    <XrayProblem
      v-if="problem"
      :problem="problem"
      :retrying="retrying"
      @retry="retry"
    />

    <div
      v-else-if="!home || !layout"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="empty"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-empty
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        ref="emptyTitle"
        tabindex="-1"
        class="font-display text-lg font-bold text-highlighted focus:outline-none"
        data-xray-empty-title
      >
        {{ t("xray.empty.title") }}
      </h2>
      <p class="text-sm text-muted">{{ t("xray.empty.text") }}</p>
      <div class="mt-2 flex flex-wrap justify-center gap-2">
        <UButton
          :href="AREAS_PATH"
          external
          icon="i-mdi-sofa-outline"
          :label="t('xray.empty.open_areas')"
          @click="openAreas"
        />
        <!-- Without areas, nothing has a room: the list is still the way out. -->
        <UButton
          v-if="home.noRoom.length > 0"
          :to="{ path: '/xray/no-room', query: keptQuery(route.query) }"
          color="neutral"
          variant="outline"
          icon="i-mdi-arrow-right"
          :label="t('xray.empty.no_room')"
          data-xray-empty-no-room
        />
      </div>
    </div>

    <XrayProblems
      v-else-if="lens === 'problems' && overview"
      :home="home"
      :overview="overview"
      :view="view"
      @choose="remember"
    />

    <XrayConnections
      v-else-if="lens === 'connections' && overview"
      :home="home"
      :overview="overview"
      :view="view"
      @choose="remember"
    />

    <XrayUses
      v-else-if="lens === 'who_uses' && overview"
      :home="home"
      :overview="overview"
      :view="view"
      @choose="remember"
    />

    <XrayEnergy
      v-else-if="lens === 'energy' && overview"
      :home="home"
      :overview="overview"
      :view="view"
      @choose="remember"
    />

    <div
      v-else-if="view === 'list' && overview"
      ref="listPane"
      class="min-h-0 flex-1 overflow-y-auto"
    >
      <XrayNoRoomHero view="list" :home="home" :overview="overview">
        <XrayList :home="home" :overview="overview" :mark="mark">
          <template #views>
            <XrayBar lens="rooms" :view="view" @choose="remember" />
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
            :lens="lens"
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
                <XrayBar lens="rooms" :view="view" floating @choose="remember">
                  <!--
                    The root needs no crumb: one step says nothing the lenses
                    do not. Only a screen reader still hears where it is, so
                    the bar measures nothing for it and keeps one row.
                  -->
                  <template #crumb>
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
                {{
                  t("xray.look.more_below", { count: drawn?.belowCount ?? 0 })
                }}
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
                {{
                  t("xray.look.more_right", { count: drawn?.rightCount ?? 0 })
                }}
              </UButton>
              <XrayRoomsLegend class="min-w-0" />
            </div>
          </XrayPictureFrame>
        </div>
      </XrayNoRoomHero>
      <XraySide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :home="home"
      />
    </div>
  </div>
</template>
