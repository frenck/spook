<script setup lang="ts">
/**
 * One floor through the Problems lens: its rooms with what wants a look in
 * them, and the repairs on the floor itself. Beside them, in words, the
 * same by why. Or the same floor as a list.
 *
 * The same Problems as the whole home, given the home cut down to this
 * floor (`homeOfFloor`) and what wants a look on it. A repair that sits in
 * no room and on no floor is on the whole home only.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayFloorProblems } from "../../composables/xray-problems";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { homeOfFloor, readHome } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayProblemsHome from "./XrayProblemsHome.vue";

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

// Back to the whole home, in the same view.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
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
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2 class="font-display text-lg font-bold text-highlighted" tabindex="-1">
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
