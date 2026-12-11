<script setup lang="ts">
/**
 * A device inside a room, through Always on: its icon, its name, and what
 * it never goes below. In the colour of Always on when it is, orange with
 * words when I cannot tell yet, faded when it measures nothing. A link to
 * the device, the lens kept.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { TILE_WIDTH, type PlacedTile } from "../../xray-area";
import { deviceIconOf } from "../../xray-area-icons";
import type { AlwaysOnDevice } from "../../xray-always-on";
import { roomDeviceWords } from "../../xray-always-on-words";
import type { EnergyDevice } from "../../xray-energy-room";
import { focusPath } from "../../xray-focus";

const props = defineProps<{
  tile: PlacedTile;
  device: EnergyDevice;
  alwaysOn: AlwaysOnDevice | undefined;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const room = computed(() => props.tile.device);
const words = computed(() =>
  roomDeviceWords(
    room.value.name,
    props.device.role,
    props.alwaysOn,
    language.value,
    t,
  ),
);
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
    :data-always="words.always || undefined"
    :data-missing="words.unsure || undefined"
    :data-twin="room.integrations > 1 || undefined"
    :aria-label="words.label"
    draggable="false"
    data-xray-device
    :data-xray-always-on-device-tile="room.id"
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
      data-xray-always-on-value
    >
      {{ words.value }}
    </span>
    <span v-if="words.sub" class="xray-node-sub" aria-hidden="true">
      {{ words.sub }}
    </span>
  </RouterLink>
</template>
