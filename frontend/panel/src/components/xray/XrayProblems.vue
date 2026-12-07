<script setup lang="ts">
/**
 * The Problems lens on the whole home: what wants a look, room by room.
 * The same house as Rooms.
 *
 * What wants a look is asked for here, and only here: Rooms never pays for
 * it. See `composables/xray-problems.ts` for what asks again.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { useStrings } from "../../composables/strings";
import { useXrayProblems } from "../../composables/xray-problems";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import type { Home } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayProblemsHome from "./XrayProblemsHome.vue";

defineProps<{
  home: Home;
  overview: XrayOverview;
  view: XrayView;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();
const { problems, problem, retrying, retry } = useXrayProblems();
</script>

<template>
  <div v-if="problem" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <!-- Rooms needs none of this: the way there stays. -->
    <XrayBar
      lens="problems"
      :view="view"
      class="px-3 pt-4 sm:px-8"
      @choose="emit('choose', $event)"
    />
    <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
  </div>

  <div
    v-else-if="!problems"
    class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    role="status"
    data-xray-loading
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
    <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
  </div>

  <XrayProblemsHome
    v-else
    :home="home"
    :overview="overview"
    :problems="problems"
    :view="view"
    @choose="emit('choose', $event)"
  />
</template>
