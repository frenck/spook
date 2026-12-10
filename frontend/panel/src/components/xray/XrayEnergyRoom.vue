<script setup lang="ts">
/**
 * X-ray inside one room, through the Energy lens: what each device in it
 * uses right now, or used today, and how that counts.
 *
 * The room is followed like under Rooms (`useXrayArea`), what measures like
 * on the whole home (`useXrayEnergy`). Now reads the states every five
 * seconds; Today and Always on ask the recorder's statistics, only while
 * they show.
 */
import { computed, onScopeDispose, shallowRef } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { useXrayArea } from "../../composables/xray-area";
import {
  useEnergyShows,
  useEnergyWhen,
  useXrayEnergy,
} from "../../composables/xray-energy";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import SpookGhost from "../SpookGhost.vue";
import XrayAlwaysOnRoom from "./XrayAlwaysOnRoom.vue";
import XrayEnergyRoomView from "./XrayEnergyRoomView.vue";
import XrayEnergyTodayFollow from "./XrayEnergyTodayFollow.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayLenses from "./XrayLenses.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayRoomWhere, { type XrayRoomFloor } from "./XrayRoomWhere.vue";

const props = defineProps<{ areaId: string }>();

/** How often the numbers of Now are worked out again. */
const STATES_EVERY = 5_000;

const t = useStrings();
const hass = useHass();
const route = useRoute();
const when = useEnergyWhen();
const shows = useEnergyShows();
const room = useXrayArea(props.areaId);
const energy = useXrayEnergy();

// Back where it came from: the lens and the view it was in.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

// The states, as they were at the last look: calm numbers, never one per
// second.
const states = shallowRef(hass.value.states);
const timer = setInterval(() => {
  states.value = hass.value.states;
}, STATES_EVERY);
onScopeDispose(() => clearInterval(timer));

const view = computed(() => {
  const current = room.view.value;
  return current?.area ? { ...current, area: current.area } : undefined;
});
const area = computed(() => view.value?.area.area ?? undefined);
const floor = computed((): XrayRoomFloor | undefined => {
  const on = view.value?.overview.floors.find((each) =>
    each.areas.includes(props.areaId),
  );
  return on ? { id: on.id, name: on.name } : undefined;
});

const problem = computed(() => room.problem.value ?? energy.problem.value);
const retrying = computed(() => room.retrying.value || energy.retrying.value);
const retry = () => {
  if (room.problem.value) {
    room.retry();
  }
  if (energy.problem.value) {
    energy.retry();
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
      v-else-if="!room.view.value || !energy.energy.value"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!view || !area"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2 class="font-display text-lg font-bold text-highlighted">
        {{ t("xray.room.missing.title") }}
      </h2>
      <p class="text-sm text-muted">{{ t("xray.room.missing.text") }}</p>
      <UButton
        :to="wholeHome"
        icon="i-mdi-arrow-left"
        color="neutral"
        variant="outline"
        :label="t('xray.room.back')"
        class="mt-2"
      />
    </div>

    <XrayAlwaysOnRoom
      v-else-if="shows === 'always_on'"
      :view="view"
      :area="area"
      :floor="floor"
      :energy="energy.energy.value"
    />

    <XrayEnergyTodayFollow
      v-else-if="when === 'today' && energy.energy.value.set_up"
      v-slot="follow"
    >
      <div
        v-if="follow.problem || !follow.today?.statistics"
        class="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        <div class="flex flex-col items-start gap-3 px-3 pt-4 sm:px-8">
          <div class="flex flex-wrap items-start gap-3">
            <XrayRoomWhere
              :area="area"
              :floor="floor"
              lens="energy"
              class="xray-float"
            />
            <XrayLenses lens="energy" room class="xray-float" />
          </div>
          <XrayEnergyWhen :when="when" class="xray-float" />
        </div>

        <XrayProblem
          v-if="follow.problem"
          :problem="follow.problem"
          :retrying="follow.retrying"
          @retry="follow.retry"
        />
        <div
          v-else-if="!follow.today"
          class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
          role="status"
          data-xray-loading
        >
          <SpookGhost
            :light="!hass.themes.darkMode"
            mood="looking"
            :size="72"
          />
          <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
        </div>
        <div
          v-else
          class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          data-xray-energy-no-statistics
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

      <XrayEnergyRoomView
        v-else
        :view="view"
        :area="area"
        :floor="floor"
        :energy="energy.energy.value"
        when="today"
        :states="states"
        :today="follow.today"
      />
    </XrayEnergyTodayFollow>

    <!-- Without energy settings, Today asks nothing: there is nothing to add up. -->
    <XrayEnergyRoomView
      v-else
      :view="view"
      :area="area"
      :floor="floor"
      :energy="energy.energy.value"
      :when="when"
      :states="states"
    />
  </div>
</template>
