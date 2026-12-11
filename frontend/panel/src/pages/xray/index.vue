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
import { computed, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import XrayConnections from "../../components/xray/XrayConnections.vue";
import XrayEnergy from "../../components/xray/XrayEnergy.vue";
import XrayProblems from "../../components/xray/XrayProblems.vue";
import XrayUses from "../../components/xray/XrayUses.vue";
import XrayProblem from "../../components/xray/XrayProblem.vue";
import XrayRooms from "../../components/xray/XrayRooms.vue";
import SpookGhost from "../../components/SpookGhost.vue";
import { useKeptFocus } from "../../composables/kept-focus";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { keptQuery, useXrayLens } from "../../composables/xray-lens";
import { useXrayView } from "../../composables/xray-view";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { readHome } from "../../xray";
import { isListMark } from "../../xray-list";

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
const rooms = useTemplateRef<InstanceType<typeof XrayRooms>>("rooms");
const listPane = computed(() => rooms.value?.listPane ?? null);
const emptyTitle = useTemplateRef<HTMLElement>("emptyTitle");
useKeptFocus(listPane, () => emptyTitle.value);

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
      v-else-if="!home"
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

    <XrayRooms
      v-else-if="overview"
      ref="rooms"
      :home="home"
      :overview="overview"
      :view="view"
      :mark="mark"
      @choose="remember"
    />
  </div>
</template>
