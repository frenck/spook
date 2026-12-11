<script setup lang="ts">
/**
 * A device inside a room, through the Energy lens: its icon, its name, and
 * what it uses. Hollow and dashed when nothing adds it up, faded when it
 * measures nothing. A link to the device, the lens kept.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { TILE_WIDTH, type PlacedTile } from "../../xray-area";
import { deviceIconOf } from "../../xray-area-icons";
import type { EnergyWhen } from "../../xray-energy-home";
import type { EnergyDevice } from "../../xray-energy-room";
import {
  deviceLabel,
  tileWords,
  type AreaName,
} from "../../xray-energy-room-words";
import { focusPath } from "../../xray-focus";

const props = defineProps<{
  tile: PlacedTile;
  device: EnergyDevice;
  when: EnergyWhen;
  areaName: AreaName;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const words = computed(() =>
  tileWords(props.device, props.when, language.value, t),
);
const label = computed(() =>
  deviceLabel(props.device, props.when, language.value, props.areaName, t),
);
const room = computed(() => props.tile.device);
</script>

<template>
  <RouterLink
    :to="{ path: focusPath(room.id), query: keptQuery(route.query) }"
    class="xray-node absolute -translate-x-1/2"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y - 30}px`,
      width: `${TILE_WIDTH - 4}px`,
    }"
    :data-role="device.role"
    :data-missing="device.missing || undefined"
    :data-twin="room.integrations > 1 || undefined"
    :aria-label="label"
    draggable="false"
    data-xray-device
    :data-xray-energy-device="room.id"
  >
    <span class="xray-node-box" aria-hidden="true">
      <UIcon
        :name="
          deviceIconOf({
            kind: room.kind,
            domain: room.device.domain,
            icon: room.device.icon,
          })
        "
        class="size-6"
      />
    </span>
    <span class="xray-node-name" data-wrap aria-hidden="true">{{
      room.name
    }}</span>
    <span
      v-if="words.value"
      class="xray-node-value"
      aria-hidden="true"
      data-xray-energy-value
    >
      {{ words.value }}
    </span>
    <span v-if="words.sub" class="xray-node-sub" aria-hidden="true">
      {{ words.sub }}
    </span>
  </RouterLink>
</template>
