<script setup lang="ts">
/**
 * The Energy lens on the whole home: what the home uses right now, or used
 * today, room by room. The same house as Rooms.
 *
 * What measures is asked for here, and only here: Rooms never pays for it.
 * What it measures right now comes from the states, read again every five
 * seconds: calm numbers, never one per second. Today asks the recorder's
 * statistics, only while it shows, and so does Always on. See
 * `composables/xray-energy.ts`.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, onScopeDispose, shallowRef } from "vue";
import { useStrings } from "../../composables/strings";
import {
  useEnergyShows,
  useEnergyWhen,
  useXrayEnergy,
} from "../../composables/xray-energy";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import type { DrawnFloor, Home } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayAlwaysOn from "./XrayAlwaysOn.vue";
import XrayBar from "./XrayBar.vue";
import XrayEnergyHome from "./XrayEnergyHome.vue";
import XrayEnergyTodayFollow from "./XrayEnergyTodayFollow.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  view: XrayView;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

/** How often the numbers of Now are worked out again. */
const STATES_EVERY = 5_000;

const t = useStrings();
const hass = useHass();

// On a floor, the other lenses lead to the whole home, but the ones with a
// page for one floor stay on it.
const onFloor = computed(() =>
  props.floor ? { away: "/xray", floor: true } : {},
);
const when = useEnergyWhen();
const shows = useEnergyShows();
const { energy, problem, retrying, retry } = useXrayEnergy();

// The states, as they were at the last look. Home Assistant hands a new
// `hass` on every change; the numbers follow at most every five seconds.
const states = shallowRef(hass.value.states);
const at = shallowRef(new Date());
const timer = setInterval(() => {
  states.value = hass.value.states;
  at.value = new Date();
}, STATES_EVERY);
onScopeDispose(() => clearInterval(timer));
</script>

<template>
  <div v-if="problem" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <!-- Rooms needs none of this: the way there stays. -->
    <XrayBar
      v-bind="onFloor"
      lens="energy"
      :view="view"
      class="px-3 pt-4 sm:px-8"
      @choose="emit('choose', $event)"
    />
    <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
  </div>

  <div
    v-else-if="!energy"
    class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    role="status"
    data-xray-loading
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
    <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
  </div>

  <XrayAlwaysOn
    :floor="floor"
    v-else-if="shows === 'always_on'"
    :home="home"
    :overview="overview"
    :energy="energy"
    :view="view"
    @choose="emit('choose', $event)"
  />

  <XrayEnergyTodayFollow
    v-else-if="when === 'today' && energy.set_up"
    v-slot="follow"
  >
    <div
      v-if="follow.problem"
      class="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div class="flex flex-col gap-3 px-3 pt-4 sm:px-8">
        <XrayBar
          v-bind="onFloor"
          lens="energy"
          :view="view"
          @choose="emit('choose', $event)"
        />
        <XrayEnergyWhen :when="when" class="xray-float self-start" />
      </div>
      <XrayProblem
        :problem="follow.problem"
        :retrying="follow.retrying"
        @retry="follow.retry"
      />
    </div>

    <div
      v-else-if="!follow.today"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!follow.today.statistics"
      class="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-xray-energy-no-statistics
    >
      <div class="flex flex-col gap-3 px-3 pt-4 sm:px-8">
        <XrayBar
          v-bind="onFloor"
          lens="energy"
          :view="view"
          @choose="emit('choose', $event)"
        />
        <XrayEnergyWhen :when="when" class="xray-float self-start" />
      </div>
      <div
        class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      >
        <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
        <h2 class="font-display text-lg font-bold text-highlighted">
          {{ t("xray.energy.no_statistics.title") }}
        </h2>
        <p class="text-sm text-muted">
          {{ t("xray.energy.no_statistics.text") }}
        </p>
      </div>
    </div>

    <XrayEnergyHome
      :floor="floor"
      v-else
      :home="home"
      :overview="overview"
      :energy="energy"
      :view="view"
      when="today"
      :states="states"
      :at="at"
      :today="follow.today"
      @choose="emit('choose', $event)"
    />
  </XrayEnergyTodayFollow>

  <!-- Without energy settings, Today asks nothing: there is nothing to add up. -->
  <XrayEnergyHome
    :floor="floor"
    v-else
    :home="home"
    :overview="overview"
    :energy="energy"
    :view="view"
    :when="when"
    :states="states"
    :at="at"
    @choose="emit('choose', $event)"
  />
</template>
