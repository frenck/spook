<script setup lang="ts">
/**
 * One room through the Energy lens, once everything is read: the picture
 * beside the words, and on a phone the words with a row per device.
 */
import type { HassEntity } from "@spook/shared/hass";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import { computed } from "vue";
import type { XrayAreaView } from "../../composables/xray-area";
import { useStrings } from "../../composables/strings";
import { layoutRoom, roomTileHeight } from "../../xray-area";
import type { EnergyWhen } from "../../xray-energy-home";
import { readEnergyRoom, type EnergyGroup } from "../../xray-energy-room";
import { groupName, type AreaName } from "../../xray-energy-room-words";
import XrayEnergyRoomPicture from "./XrayEnergyRoomPicture.vue";
import XrayEnergyRoomRows from "./XrayEnergyRoomRows.vue";
import XrayEnergyRoomSide from "./XrayEnergyRoomSide.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayLenses from "./XrayLenses.vue";
import XrayRoomWhere, { type XrayRoomFloor } from "./XrayRoomWhere.vue";

const props = defineProps<{
  view: XrayAreaView & { area: NonNullable<XrayAreaView["area"]> };
  area: { id: string; name: string; icon: string | null };
  floor: XrayRoomFloor | undefined;
  energy: XrayEnergy;
  when: EnergyWhen;
  states: Readonly<Record<string, HassEntity>>;
  today?: XrayEnergyToday;
}>();
const t = useStrings();

/** A device says a little more than under Rooms: its number. */
const TILE_HEIGHT = 148;

const areaName: AreaName = (area) =>
  area === null
    ? t("xray.energy.room.no_room")
    : (props.view.overview.areas.find((each) => each.id === area)?.name ??
      area);

const reading = computed(() =>
  readEnergyRoom(
    props.view.area,
    props.view.overview,
    props.energy,
    props.when,
    props.states,
    props.today,
  ),
);

// Wide enough for its name on its border, its icon and its count: the
// name of a meter in another room is a long one. About as wide as its
// capitals and their spacing; too narrow and the icon is squeezed out.
const widthFor = (group: EnergyGroup) =>
  80 + 8.5 * (groupName(group, areaName, t).length + 4);

const layout = computed(() =>
  layoutRoom(
    {
      groups: reading.value.groups.map((group) => ({
        ...group,
        minWidth: widthFor(group),
      })),
      loose: [],
      doors: [],
    },
    () => "",
    undefined,
    roomTileHeight(reading.value.groups, TILE_HEIGHT),
  ),
);
</script>

<template>
  <div
    class="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden"
  >
    <XrayEnergyRoomPicture
      class="max-lg:hidden lg:flex-1"
      :reading="reading"
      :layout="layout"
      :area="area"
      :floor="floor"
      :area-name="areaName"
    />

    <div
      class="flex flex-col items-start gap-3 px-3 pt-4 lg:hidden"
      data-xray-energy-room-bar
    >
      <XrayRoomWhere
        :area="area"
        :floor="floor"
        lens="energy"
        class="xray-float"
      />
      <XrayLenses lens="energy" room class="xray-float" />
      <XrayEnergyWhen :when="when" class="xray-float" />
    </div>

    <XrayEnergyRoomSide
      class="bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-l lg:border-default"
      :reading="reading"
      :area="area"
      :floor="floor?.name"
      :area-name="areaName"
    >
      <XrayEnergyRoomRows
        class="lg:hidden"
        :reading="reading"
        :area-name="areaName"
      />
    </XrayEnergyRoomSide>
  </div>
</template>
