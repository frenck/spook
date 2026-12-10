<script setup lang="ts">
/**
 * Always on, on the whole home: what is asked, and what shows while it is
 * not there. Without energy settings nothing is asked: there is nothing
 * to tell it by. A read that failed says so, with the way to try again,
 * never a home that silently shows less.
 */
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import type { DrawnFloor, Home } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayAlwaysOnEmpty from "./XrayAlwaysOnEmpty.vue";
import XrayAlwaysOnFollow from "./XrayAlwaysOnFollow.vue";
import XrayAlwaysOnHome from "./XrayAlwaysOnHome.vue";
import XrayBar from "./XrayBar.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  energy: XrayEnergy;
  view: XrayView;
  /** On a floor's page: the home is only this floor. */
  floor?: DrawnFloor;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();

// On a floor, the other lenses lead to the whole home, but the ones with a
// page for one floor stay on it.
const onFloor = computed(() =>
  props.floor ? { away: "/xray", floor: true } : {},
);
</script>

<template>
  <div
    v-if="!energy.set_up"
    class="flex min-h-0 flex-1 flex-col overflow-y-auto"
  >
    <div class="flex flex-col gap-3 px-3 pt-4 sm:px-8">
      <XrayBar
        v-bind="onFloor"
        lens="energy"
        :view="view"
        @choose="emit('choose', $event)"
      />
      <XrayEnergyWhen when="always_on" class="xray-float self-start" />
    </div>
    <XrayAlwaysOnEmpty kind="no_settings" />
  </div>

  <XrayAlwaysOnFollow v-else v-slot="follow">
    <div
      v-if="
        follow.problem ||
        !follow.alwaysOn ||
        !follow.alwaysOn.statistics ||
        !follow.alwaysOn.set_up
      "
      class="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div class="flex flex-col gap-3 px-3 pt-4 sm:px-8">
        <XrayBar
          v-bind="onFloor"
          lens="energy"
          :view="view"
          @choose="emit('choose', $event)"
        />
        <XrayEnergyWhen when="always_on" class="xray-float self-start" />
      </div>

      <XrayProblem
        v-if="follow.problem"
        :problem="follow.problem"
        :retrying="follow.retrying"
        @retry="follow.retry"
      />
      <div
        v-else-if="!follow.alwaysOn"
        class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
        role="status"
        data-xray-loading
      >
        <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
        <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
      </div>
      <XrayAlwaysOnEmpty
        v-else-if="!follow.alwaysOn.set_up"
        kind="no_settings"
      />
      <XrayAlwaysOnEmpty
        v-else
        kind="no_statistics"
        @try-again="follow.refresh"
      />
    </div>

    <XrayAlwaysOnHome
      :floor="floor"
      v-else
      :home="home"
      :overview="overview"
      :energy="energy"
      :view="view"
      :always-on="follow.alwaysOn"
      @choose="emit('choose', $event)"
    />
  </XrayAlwaysOnFollow>
</template>
