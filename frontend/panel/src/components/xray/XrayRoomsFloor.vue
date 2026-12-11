<script setup lang="ts">
/**
 * One floor through the Rooms lens: its rooms, drawn the way the whole
 * home draws them, every device a square. Beside them, in words, what the
 * picture shows of this floor. Or the same floor as a list.
 *
 * The same Rooms as the whole home, given the home cut down to this floor
 * (`homeOfFloor`). Its counts are the floor's, and what it has no number
 * for, like entities, it leaves out.
 */
import { computed, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { provideFloorOutside } from "../../composables/floor-outside";
import { useKeptFocus } from "../../composables/kept-focus";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { keptQuery } from "../../composables/xray-lens";
import { useListMark } from "../../composables/xray-list-mark";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { homeOfFloor, readHome } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayFloorOutside from "./XrayFloorOutside.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayRooms from "./XrayRooms.vue";

const props = defineProps<{ floorId: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { overview, problem, retrying, retry } = useXrayOverview();
const { view, remember } = useXrayView();

const home = computed(() =>
  overview.value ? readHome(overview.value) : undefined,
);
const floorHome = computed(() =>
  home.value ? homeOfFloor(home.value, props.floorId) : undefined,
);
const floor = computed(() => floorHome.value?.floors[0]);
// Its mark is held here, not by the switch: a reload of Spook hides the
// switch, and a mark still waiting is asked again once Spook is back.
provideFloorOutside(props.floorId, floor);
const mark = useListMark(floorHome);

// A floor without a single area has no rooms to draw.
const empty = computed(() => floor.value?.areas.length === 0);

// Back to the whole home, in the same view.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

// A floor whose last area leaves while its list has the focus: the title
// of what is left holds it, never lost to the page.
const rooms = useTemplateRef<InstanceType<typeof XrayRooms>>("rooms");
const listPane = computed(() => rooms.value?.listPane ?? null);
const emptyTitle = useTemplateRef<HTMLElement>("emptyTitle");
useKeptFocus(listPane, () => emptyTitle.value);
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
      v-else-if="!home || !overview"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!floorHome || !floor || empty"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      :data-xray-missing="!floor || undefined"
      :data-xray-floor-empty="empty || undefined"
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        ref="emptyTitle"
        class="font-display text-lg font-bold text-highlighted"
        tabindex="-1"
      >
        {{ t(empty ? "xray.floor.empty.title" : "xray.floor.missing.title") }}
      </h2>
      <p class="text-sm text-muted">
        {{ t(empty ? "xray.floor.empty.text" : "xray.floor.missing.text") }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
      <!-- A yard with no areas yet is still outside. -->
      <XrayFloorOutside v-if="floor" class="mt-6 w-full text-left" />
    </div>

    <XrayRooms
      v-else
      ref="rooms"
      :home="floorHome"
      :overview="overview"
      :view="view"
      :mark="mark"
      :floor="floor"
      @choose="remember"
    />
  </div>
</template>
