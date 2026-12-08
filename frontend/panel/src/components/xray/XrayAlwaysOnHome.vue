<script setup lang="ts">
/**
 * Always on, drawn: the same house as Rooms, per room what it never goes
 * below with a thin bar for its share of the home, and beside it the home
 * and its devices. Or the same as a list.
 *
 * Gets what it draws: the map of what measures, and what is always on.
 * Asks for nothing itself.
 */
import type { XrayAlwaysOn } from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import {
  cornerHeight,
  layoutHome,
  type DrawnArea,
  type Home,
  type Sizes,
} from "../../xray";
import { readAlwaysOnHome } from "../../xray-always-on";
import { homeParts, roomWords } from "../../xray-always-on-words";
import {
  alwaysOnCornerLineHeight,
  alwaysOnTileHeight,
} from "../../xray-energy-fit";
import XrayAlwaysOnList from "./XrayAlwaysOnList.vue";
import XrayAlwaysOnSide from "./XrayAlwaysOnSide.vue";
import XrayAlwaysOnTile from "./XrayAlwaysOnTile.vue";
import XrayAlwaysOnTotal from "./XrayAlwaysOnTotal.vue";
import XrayBar from "./XrayBar.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayPicture from "./XrayPicture.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  energy: XrayEnergy;
  view: XrayView;
  alwaysOn: XrayAlwaysOn;
}>();
const emit = defineEmits<{
  choose: [view: XrayView];
}>();

const t = useStrings();
const hass = useHass();
const language = computed(() => hass.value.language || "en");

const reading = computed(() =>
  readAlwaysOnHome(props.home, props.overview, props.energy, props.alwaysOn),
);
const parts = computed(() => homeParts(reading.value, props.energy.sources, t));

const wordsOf = (id: string | null, name: string) =>
  roomWords(
    reading.value.rooms.get(id)!,
    name,
    reading.value.setUp,
    language.value,
    t,
  );

const noRoom = computed(() => reading.value.rooms.get(null)!);
const noRoomWords = computed(() =>
  wordsOf(null, t("xray.corner.label", { count: props.home.noRoom.length })),
);

// The corner draws no kWh a day, the tiles do. Only a number with a part
// missing gets its line there: without it, the number reads as whole.
const noRoomLine = computed(() =>
  noRoomWords.value.amount && noRoom.value.partMissing
    ? noRoomWords.value.line
    : undefined,
);

// As tall as it takes to cut nothing, like the tiles of Now and Today.
const sizes = computed<Sizes>(() => ({
  tile: (area: DrawnArea, width: number) => {
    const room = reading.value.rooms.get(area.id)!;
    const words = wordsOf(area.id, area.name);
    return alwaysOnTileHeight(area, width, {
      amount: words.amount !== undefined,
      line: words.line,
      foot: words.foot.text,
      devices: room.room.devices,
      language: language.value,
    });
  },
  corner: (count: number) =>
    cornerHeight(count) + 40 + alwaysOnCornerLineHeight(noRoomLine.value),
}));

const layout = computed(() =>
  layoutHome(props.home, () => undefined, sizes.value),
);

const floorOf = (areaId: string) =>
  props.home.floors.find((floor) =>
    floor.areas.some((area) => area.id === areaId),
  )?.name;
</script>

<template>
  <div
    v-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-always-on
  >
    <XrayAlwaysOnList :reading="reading" :parts="parts">
      <template #bar>
        <XrayBar lens="energy" :view="view" @choose="emit('choose', $event)" />
        <!-- On a phone the switch sits in the card above the rooms. -->
        <div class="flex max-lg:hidden">
          <XrayEnergyWhen when="always_on" class="xray-float overflow-x-auto" />
        </div>
      </template>
    </XrayAlwaysOnList>
  </div>

  <div
    v-else
    class="flex min-h-0 flex-1 flex-col lg:flex-row"
    data-xray-always-on
  >
    <!-- On a phone, what the home never goes below comes before the picture. -->
    <div class="border-b border-default bg-default p-4 lg:hidden">
      <XrayAlwaysOnTotal :reading="reading" :parts="parts" compact />
    </div>

    <div
      class="relative flex h-[70dvh] shrink-0 lg:h-auto lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        class="min-w-0 flex-1"
        :home="home"
        :layout="layout"
        :heard-of="() => []"
        :corner-label="noRoomWords.label"
      >
        <template #tile="{ tile }">
          <XrayAlwaysOnTile
            :tile="tile"
            :floor="floorOf(tile.area.id)"
            :room="reading.rooms.get(tile.area.id)!"
            :set-up="reading.setUp"
          />
        </template>

        <template #corner>
          <span
            v-if="noRoomWords.amount"
            class="xray-energy-amount mt-2"
            data-always
            aria-hidden="true"
          >
            {{ noRoomWords.amount.number
            }}<small>{{ noRoomWords.amount.unit }}</small>
          </span>
          <span
            v-if="noRoomLine"
            class="xray-energy-share mt-1.5"
            aria-hidden="true"
            data-xray-always-on-line
          >
            {{ noRoomLine }}
          </span>
          <span class="mt-2.5 flex flex-wrap gap-1.25" aria-hidden="true">
            <span
              v-for="device in home.noRoom"
              :key="device.id"
              class="xray-square"
              :data-measures="noRoom.room.measuring.has(device.id) || undefined"
              :data-missing="noRoom.cannotTell.has(device.id) || undefined"
            />
          </span>
          <span
            v-if="noRoom.room.counted || noRoom.room.notCounted > 0"
            class="xray-energy-foot mt-1.5"
            :data-tone="noRoomWords.foot.tone"
            aria-hidden="true"
          >
            {{ noRoomWords.foot.text }}
          </span>
        </template>

        <template #legend>
          <ul
            class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-2.5 max-sm:py-2 max-sm:text-xs font-medium text-(--xray-muted)"
            :aria-label="t('xray.energy.always_on.legend.label')"
            @pointerdown.stop
            @wheel.stop
          >
            <li class="flex items-center gap-2">
              <span
                class="xray-energy-bar inline-block w-7.5"
                data-always
                aria-hidden="true"
              >
                <span style="width: 100%" />
              </span>
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.energy.always_on.legend.share") }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.energy.always_on.legend.share_text")}`
                }}</span>
              </span>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="inline-block h-3.5 w-5 rounded-[4px] border border-dashed border-(--xray-border-2)"
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.energy.tile.nothing") }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-square"
                data-measures
                data-missing
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.energy.always_on.legend.cannot_tell") }}
              </b>
            </li>
          </ul>
        </template>
      </XrayPicture>

      <div
        class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col gap-2"
      >
        <XrayBar
          lens="energy"
          :view="view"
          floating
          @choose="emit('choose', $event)"
        />
        <div class="flex">
          <XrayEnergyWhen
            when="always_on"
            class="xray-float pointer-events-auto overflow-x-auto"
          />
        </div>
      </div>
    </div>

    <XrayAlwaysOnSide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="reading"
      :parts="parts"
      total-above
    />
  </div>
</template>
