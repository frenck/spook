<script setup lang="ts">
/**
 * One floor through the Problems lens: its rooms with what wants a look in
 * them, and the repairs on the floor itself. Beside them, in words, the
 * same by why. Or the same floor as a list.
 *
 * The same Problems as the whole home, given the home cut down to this
 * floor (`homeOfFloor`) and what wants a look on it. A repair that sits in
 * no room and on no floor is on the whole home only.
 *
 * Opened from a repair, the way back to it stays on every state of the
 * page: a floor gone since, or one whose read failed, cannot say the
 * repair, so the whole home does.
 */
import { computed, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useKeptFocus } from "../../composables/kept-focus";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { useFromRepair } from "../../composables/xray-from-repair";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayFloorProblems } from "../../composables/xray-problems";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { homeOfFloor, readHome } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayFromRepair from "./XrayFromRepair.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayProblemsHome from "./XrayProblemsHome.vue";
import XrayReadFailed from "./XrayReadFailed.vue";

const props = defineProps<{ floorId: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const {
  overview,
  problem: overviewProblem,
  retrying: overviewRetrying,
  retry: overviewRetry,
} = useXrayOverview();
const {
  problems,
  problem: problemsProblem,
  retrying: problemsRetrying,
  retry: problemsRetry,
} = useXrayFloorProblems(props.floorId);
const { view, remember } = useXrayView();

// Either answer failing is the page failing: trying again asks both.
const problem = computed(() => overviewProblem.value ?? problemsProblem.value);
const retrying = computed(
  () => overviewRetrying.value || problemsRetrying.value,
);
const retry = () => {
  if (overviewProblem.value) {
    overviewRetry();
  }
  if (problemsProblem.value) {
    problemsRetry();
  }
};

const home = computed(() =>
  overview.value ? readHome(overview.value) : undefined,
);
const floorHome = computed(() =>
  home.value ? homeOfFloor(home.value, props.floorId) : undefined,
);
const floor = computed(() => floorHome.value?.floors[0]);

// A floor without a single area has no rooms to draw. A floor the answer
// says is gone is gone, whatever the overview still says.
const empty = computed(() => floor.value?.areas.length === 0);
const missing = computed(() => !floor.value || problems.value === null);

const {
  repair: fromRepair,
  failed: fromRepairUnread,
  retrying: fromRepairRetrying,
  retry: fromRepairRetry,
} = useFromRepair(
  problems,
  () => problems.value === null || problemsProblem.value !== undefined,
);

// Back to the whole home, in the same view.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

// A floor whose last area leaves while the page has the focus: the title
// of what is left holds it, never lost to the page.
const page = useTemplateRef<HTMLElement>("page");
const emptyTitle = useTemplateRef<HTMLElement>("emptyTitle");
useKeptFocus(page, () => emptyTitle.value);
</script>

<template>
  <div ref="page" class="xray flex min-h-0 flex-1 flex-col" data-xray-page>
    <!-- The page's own read failed: the way back to the repair stays. -->
    <template v-if="problem">
      <div v-if="fromRepair" class="px-4 pt-4 sm:px-6">
        <XrayFromRepair :repair="fromRepair" />
      </div>
      <div v-else-if="fromRepairUnread" class="px-4 pt-4 sm:px-6">
        <XrayReadFailed
          :text="t('xray.from_repair.failed')"
          :retrying="fromRepairRetrying"
          data-xray-from-repair-problem
          @retry="fromRepairRetry"
        />
      </div>
      <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
    </template>

    <div
      v-else-if="!home || !overview || problems === undefined"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="missing || empty || !floorHome || !floor || !problems"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      :data-xray-missing="missing || undefined"
      :data-xray-floor-empty="(!missing && empty) || undefined"
    >
      <!-- Gone since, or empty: the way back to the repair stays. -->
      <XrayFromRepair v-if="fromRepair" :repair="fromRepair" class="mb-4" />
      <XrayReadFailed
        v-else-if="fromRepairUnread"
        class="mb-4 text-left"
        :text="t('xray.from_repair.failed')"
        :retrying="fromRepairRetrying"
        data-xray-from-repair-problem
        @retry="fromRepairRetry"
      />
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        ref="emptyTitle"
        class="font-display text-lg font-bold text-highlighted"
        tabindex="-1"
      >
        {{ t(missing ? "xray.floor.missing.title" : "xray.floor.empty.title") }}
      </h2>
      <p class="text-sm text-muted">
        {{ t(missing ? "xray.floor.missing.text" : "xray.floor.empty.text") }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
    </div>

    <XrayProblemsHome
      v-else
      :home="floorHome"
      :overview="overview"
      :problems="problems"
      :view="view"
      :floor="floor"
      @choose="remember"
    />
  </div>
</template>
