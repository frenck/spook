<script setup lang="ts">
/**
 * One room through Always on, once everything is read: the same picture
 * as Now and Today, each device with what it never goes below, and beside
 * it the words. On a phone the words only: the lists say it all.
 */
import type { XrayAlwaysOn } from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import { computed } from "vue";
import type { XrayAreaView } from "../../composables/xray-area";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import { readHome } from "../../xray";
import { layoutRoom, roomTileHeight } from "../../xray-area";
import { readAlwaysOnHome, type AlwaysOnRoom } from "../../xray-always-on";
import { kwhADayText, wattsOf } from "../../xray-always-on-words";
import { standsFor } from "../../xray-energy-home";
import { readEnergyRoom, type EnergyGroup } from "../../xray-energy-room";
import { groupName, type AreaName } from "../../xray-energy-room-words";
import XrayAlwaysOnRoomSide from "./XrayAlwaysOnRoomSide.vue";
import XrayAlwaysOnRoomTile from "./XrayAlwaysOnRoomTile.vue";
import XrayEnergyRoomPicture from "./XrayEnergyRoomPicture.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayLenses from "./XrayLenses.vue";
import XrayRoomWhere, { type XrayRoomFloor } from "./XrayRoomWhere.vue";

const props = defineProps<{
  view: XrayAreaView & { area: NonNullable<XrayAreaView["area"]> };
  area: { id: string; name: string; icon: string | null };
  floor: XrayRoomFloor | undefined;
  energy: XrayEnergy;
  alwaysOn: XrayAlwaysOn;
}>();

const t = useStrings();
const hass = useHass();

/** A device says a little more than under Rooms: its number. */
const TILE_HEIGHT = 148;

const language = computed(() => hass.value.language || "en");

const areaName: AreaName = (area) =>
  area === null
    ? t("xray.energy.room.no_room")
    : (props.view.overview.areas.find((each) => each.id === area)?.name ??
      area);

// The groups of the room as Today draws them: what counts, parts of a
// meter elsewhere, the sources, what nothing adds up, what measures
// nothing. Read without statistics: only how each device counts.
const groups = computed(() =>
  readEnergyRoom(
    props.view.area,
    props.view.overview,
    props.energy,
    "today",
    {},
  ),
);

const reading = computed(() =>
  readAlwaysOnHome(
    readHome(props.view.overview),
    props.view.overview,
    props.energy,
    props.alwaysOn,
  ),
);

// An area not in the overview yet has nothing counted.
const room = computed<AlwaysOnRoom>(
  () =>
    reading.value.rooms.get(props.area.id) ?? {
      room: groups.value.room,
      watts: null,
      kwhADay: null,
      partMissing: false,
      share: null,
      reason: null,
      from: null,
      cannotTell: new Set(),
    },
);

const stand = computed(() => standsFor(props.view.overview));
const alwaysOnOf = (deviceId: string) =>
  reading.value.devices.get(stand.value(deviceId));

const amount = computed(() =>
  room.value.room.counted && room.value.watts !== null
    ? {
        ...wattsOf(room.value.watts, language.value),
        kwh: kwhADayText(room.value.kwhADay ?? 0, language.value, t),
      }
    : undefined,
);

// Wide enough for its name on its border, its icon and its count, like
// the room of Now and Today.
const widthFor = (group: EnergyGroup) =>
  80 + 8.5 * (groupName(group, areaName, t).length + 4);

const layout = computed(() =>
  layoutRoom(
    {
      groups: groups.value.groups.map((group) => ({
        ...group,
        minWidth: widthFor(group),
      })),
      loose: [],
      doors: [],
    },
    () => "",
    undefined,
    roomTileHeight(groups.value.groups, TILE_HEIGHT),
  ),
);
</script>

<template>
  <div
    class="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden"
    data-xray-always-on-room
  >
    <XrayEnergyRoomPicture
      class="max-lg:hidden lg:flex-1"
      :reading="groups"
      :layout="layout"
      :area="area"
      :floor="floor"
      :area-name="areaName"
      shows="always_on"
    >
      <template #value>
        <p
          v-if="amount"
          class="flex min-w-0 shrink items-baseline gap-2"
          data-xray-always-on-room-value
        >
          <span
            class="xray-energy-amount shrink-0 text-[22px]!"
            data-always
            data-xray-energy-room-number
          >
            {{ amount.number }}<small>{{ amount.unit }}</small>
          </span>
          <span class="min-w-0 text-[12px] break-words text-(--xray-dimmed)">
            {{ t("xray.energy.always_on.room.value", { kwh: amount.kwh }) }}
            <template v-if="room.partMissing">
              ·
              <span class="text-warning">
                {{ t("xray.energy.always_on.room.part_missing") }}
              </span>
            </template>
          </span>
        </p>
      </template>

      <template #tile="{ tile, device }">
        <XrayAlwaysOnRoomTile
          :tile="tile"
          :device="device"
          :always-on="alwaysOnOf(tile.device.id)"
        />
      </template>

      <template #legend>
        <ul
          class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] font-semibold text-(--xray-text)"
          :aria-label="t('xray.energy.always_on.legend.label')"
          @pointerdown.stop
          @wheel.stop
        >
          <li class="flex items-center gap-2">
            <span
              class="xray-legend-box"
              data-mark="always"
              aria-hidden="true"
            />
            {{ t("xray.energy.always_on.room.legend_always") }}
          </li>
          <li class="flex items-center gap-2">
            <span
              class="xray-legend-box"
              data-mark="missing"
              aria-hidden="true"
            />
            {{ t("xray.energy.always_on.room.legend_cannot_tell") }}
          </li>
          <li class="flex items-center gap-2">
            <span
              class="xray-legend-box"
              data-mark="nothing"
              aria-hidden="true"
            />
            {{ t("xray.energy.always_on.room.legend_nothing") }}
          </li>
        </ul>
      </template>
    </XrayEnergyRoomPicture>

    <div class="flex flex-col items-start gap-3 px-3 pt-4 lg:hidden">
      <XrayRoomWhere
        :area="area"
        :floor="floor"
        lens="energy"
        class="xray-float"
      />
      <XrayLenses lens="energy" room class="xray-float" />
      <XrayEnergyWhen when="always_on" class="xray-float" />
    </div>

    <XrayAlwaysOnRoomSide
      class="bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-l lg:border-default"
      :reading="reading"
      :room="room"
      :area="area"
      :floor="floor?.name"
    />
  </div>
</template>
