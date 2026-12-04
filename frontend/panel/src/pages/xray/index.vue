<script setup lang="ts">
/**
 * X-ray: the whole home in one picture. Its floors and areas, a square for
 * every physical thing, and beside it, in words, what the picture shows.
 *
 * Or the same home as a list, in words: floors, areas, devices. Which one
 * is in the address, so a link opens the view it was made in.
 *
 * Followed live: every change in the home asks for the whole overview again,
 * and the picture is drawn from it. The same home draws the same picture.
 */
import { computed } from "vue";
import XrayList from "../../components/xray/XrayList.vue";
import XrayNoRoomHero from "../../components/xray/XrayNoRoomHero.vue";
import XrayPicture from "../../components/xray/XrayPicture.vue";
import XraySide from "../../components/xray/XraySide.vue";
import XrayViews from "../../components/xray/XrayViews.vue";
import SpookGhost from "../../components/SpookGhost.vue";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { useXrayView } from "../../composables/xray-view";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { layoutHome, readHome, type DrawnArea } from "../../xray";

const t = useStrings();
const hass = useHass();
const { overview, problem } = useXrayOverview();
const { view, remember } = useXrayView();

// Where areas are made, in Home Assistant.
const AREAS_PATH = "/config/areas/dashboard";

const home = computed(() =>
  overview.value ? readHome(overview.value) : undefined,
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

const layout = computed(() =>
  home.value ? layoutHome(home.value, sayOf) : undefined,
);

// Without a single area, there is no picture to draw yet.
const empty = computed(() => home.value && home.value.counts.areas === 0);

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
    <div
      v-if="problem"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      data-xray-problem
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="ghosted" :size="72" />
      <p class="text-sm text-muted">{{ t(`xray.problems.${problem}`) }}</p>
    </div>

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
      <h2 class="font-display text-lg font-bold text-highlighted">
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
          to="/xray/no-room"
          color="neutral"
          variant="outline"
          icon="i-mdi-arrow-right"
          :label="t('xray.empty.no_room')"
          data-xray-empty-no-room
        />
      </div>
    </div>

    <div
      v-else-if="view === 'list' && overview"
      class="min-h-0 flex-1 overflow-y-auto"
    >
      <XrayNoRoomHero view="list" :home="home" :overview="overview">
        <XrayList :home="home" :overview="overview">
          <template #views>
            <XrayViews
              :view="view"
              class="sm:ms-auto sm:shrink-0"
              @choose="remember"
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
          class="relative flex h-[70dvh] shrink-0 lg:h-auto lg:min-w-0 lg:flex-1 lg:shrink"
        >
          <XrayPicture
            class="min-w-0 flex-1"
            :home="home"
            :layout="layout"
            :heard-of="heardOf"
          />
          <XrayViews
            :view="view"
            class="xray-float absolute top-4 right-4"
            @choose="remember"
          />
        </div>
      </XrayNoRoomHero>
      <XraySide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :home="home"
      />
    </div>
  </div>
</template>
