<script setup lang="ts">
/**
 * One floor through the What uses it lens: its rooms, drawn the way the
 * whole home draws them, each thing with its mark. Beside them, in words,
 * what uses something on this floor.
 *
 * The same page as the whole home, given the home cut down to this floor
 * (`homeOfFloor`). What I could not read stays about the whole home.
 */
import { computed, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useKeptFocus } from "../../composables/kept-focus";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { homeOfFloor, readHome } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayUses from "./XrayUses.vue";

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

// A floor without a single area has no rooms to draw.
const empty = computed(() => floor.value?.areas.length === 0);

// Back to the whole home, through the same lens and in the same view.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

// A floor that goes, or whose last area leaves, while the page has the
// focus: the title of what is left holds it, never lost to the page.
const page = useTemplateRef<HTMLElement>("page");
const title = useTemplateRef<HTMLElement>("title");
useKeptFocus(page, () => title.value);
</script>

<template>
  <div ref="page" class="xray flex min-h-0 flex-1 flex-col" data-xray-page>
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
        ref="title"
        class="font-display text-lg font-bold text-highlighted"
        tabindex="-1"
      >
        {{
          t(empty ? "xray.floor.empty.title" : "xray.uses.floor.missing_title")
        }}
      </h2>
      <p class="text-sm text-muted">
        {{
          t(empty ? "xray.floor.empty.text" : "xray.uses.floor.missing_text")
        }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
    </div>

    <XrayUses
      v-else
      :home="floorHome"
      :overview="overview"
      :view="view"
      :floor="floor"
      @choose="remember"
    />
  </div>
</template>
