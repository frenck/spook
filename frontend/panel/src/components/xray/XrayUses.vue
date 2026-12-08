<script setup lang="ts">
/**
 * The Who uses it lens on the whole home: the same house as Rooms, a
 * square per thing for how much it is used, and at the foot of each room
 * what uses something in it. Beside it, what is used the most, what is
 * found nowhere, and what I could not read. Or the same as a list.
 *
 * The counts are asked for here, and only here: Rooms never pays for
 * them. Followed live, see `composables/xray-uses.ts`.
 *
 * It only shows. Found nowhere is not the same as unused, so nothing here
 * leads to removing anything.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, shallowRef } from "vue";
import { useStrings } from "../../composables/strings";
import { useXrayUses } from "../../composables/xray-uses";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { layoutHome, type DrawnArea, type Home } from "../../xray";
import { LOTS, readUses } from "../../xray-uses";
import { usesSizes } from "../../xray-uses-layout";
import { roomSentence } from "../../xray-uses-words";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayUsesChips from "./XrayUsesChips.vue";
import XrayUsesList from "./XrayUsesList.vue";
import XrayUsesSide from "./XrayUsesSide.vue";
import XrayUsesTile from "./XrayUsesTile.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  view: XrayView;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();
const { counts, problem, retrying, retry } = useXrayUses();

const language = computed(() => hass.value.language || "en");

const reading = computed(() =>
  counts.value ? readUses(props.home, props.overview, counts.value) : undefined,
);

/** What a tile says under its squares: what uses something in it. */
const sayOf = (area: DrawnArea): string | undefined => {
  const room = reading.value?.rooms.get(area.id);
  return room ? roomSentence(room, language.value, t) : undefined;
};

// How tall what each tile says is drawn, measured by the picture, the way
// Rooms does it: a sentence wraps, never cut off.
const said = shallowRef<ReadonlyMap<string, number>>(new Map());

const layout = computed(() =>
  reading.value
    ? layoutHome(props.home, sayOf, usesSizes(said.value))
    : undefined,
);

const floorOf = (areaId: string) =>
  props.home.floors.find((floor) =>
    floor.areas.some((area) => area.id === areaId),
  )?.name;

// No room yet has no line of its own in the picture: a screen reader hears
// it with the corner.
const cornerLabel = computed(() =>
  reading.value
    ? [
        t("xray.corner.label", { count: props.home.noRoom.length }),
        roomSentence(reading.value.rooms.get(null)!, language.value, t),
      ].join(" ")
    : undefined,
);
</script>

<template>
  <div v-if="problem" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <!-- Rooms needs none of this: the way there stays. -->
    <XrayBar
      lens="who_uses"
      :view="view"
      class="px-3 pt-4 sm:px-8"
      @choose="emit('choose', $event)"
    />
    <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
  </div>

  <div
    v-else-if="!reading || !layout"
    class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    role="status"
    data-xray-loading
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
    <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
  </div>

  <div
    v-else-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-uses
  >
    <XrayUsesList :home="home" :reading="reading">
      <template #bar>
        <XrayBar
          lens="who_uses"
          :view="view"
          @choose="emit('choose', $event)"
        />
      </template>
    </XrayUsesList>
  </div>

  <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row" data-xray-uses>
    <div
      class="relative flex h-[70dvh] shrink-0 lg:h-auto lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        class="min-w-0 flex-1"
        :home="home"
        v-model:said="said"
        :layout="layout"
        :heard-of="() => []"
        :corner-label="cornerLabel"
      >
        <template #tile="{ tile }">
          <XrayUsesTile
            :tile="tile"
            :floor="floorOf(tile.area.id)"
            :reading="reading"
          />
        </template>

        <template #corner>
          <XrayUsesChips
            class="mt-3"
            :devices="home.noRoom"
            :reading="reading"
          />
        </template>

        <template #legend>
          <ul
            class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-2.5 max-sm:py-2 max-sm:text-xs font-medium text-(--xray-muted)"
            :aria-label="t('xray.uses.legend.label')"
            @pointerdown.stop
            @wheel.stop
          >
            <li class="flex items-center gap-2">
              <span
                class="xray-uses-chip"
                data-use="lots"
                data-sample
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.uses.legend.lots") }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.uses.legend.lots_text", { count: LOTS })}`
                }}</span>
              </span>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-uses-chip"
                data-use="used"
                data-sample
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.uses.legend.used") }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-uses-chip"
                data-use="nowhere"
                data-sample
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.uses.legend.nowhere") }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.uses.legend.nowhere_text")}`
                }}</span>
              </span>
            </li>
          </ul>
        </template>
      </XrayPicture>

      <XrayBar
        lens="who_uses"
        :view="view"
        floating
        class="absolute top-4 right-4 left-4"
        @choose="emit('choose', $event)"
      />
    </div>

    <XrayUsesSide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="reading"
    />
  </div>
</template>
