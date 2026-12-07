<script setup lang="ts">
/**
 * A device inside a room: its icon, its name, and a line on what stands
 * out. A button: selecting it opens the device, selecting it again closes
 * it.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import type { PlacedTile } from "../../xray-area";
import { deviceIcon } from "../../xray-area-icons";
import { TILE_WIDTH } from "../../xray-area";

const props = defineProps<{
  tile: PlacedTile;
  open: boolean;
  /** Through a lens that looks at others: this one steps back. */
  faded?: boolean;
}>();
defineEmits<{ select: [] }>();
const t = useStrings();

const device = computed(() => props.tile.device);

/** The one line under the name: what matters most, if anything. */
const sub = computed((): string | undefined => {
  const { mark, battery, integrations, behind } = device.value;
  if (mark === "unreachable") {
    return t("xray.room.tile.unreachable");
  }
  if (mark === "off") {
    return t("xray.room.tile.off");
  }
  if (mark === "low") {
    return battery === null
      ? t("xray.room.tile.low_no_level")
      : t("xray.room.tile.low", { level: battery });
  }
  if (integrations > 1) {
    return t("xray.room.tile.twin", { count: integrations });
  }
  if (behind > 0) {
    return behind === 1
      ? t("xray.room.tile.hub_one")
      : t("xray.room.tile.hub_many", { count: behind });
  }
  return undefined;
});

/** What a screen reader says: the device, and every mark it has. */
const label = computed(() => {
  const { name, mark, battery, integrations, behind } = device.value;
  const sentences = [t("xray.room.device.label", { device: name })];
  if (mark === "unreachable") {
    sentences.push(t("xray.room.device.unreachable"));
  }
  if (mark === "off") {
    sentences.push(t("xray.room.device.off"));
  }
  if (mark === "low") {
    sentences.push(
      battery === null
        ? t("xray.room.device.low_no_level")
        : t("xray.room.device.low", { level: battery }),
    );
  }
  if (integrations > 1) {
    sentences.push(t("xray.room.device.twin", { count: integrations }));
  }
  if (behind > 0) {
    sentences.push(
      behind === 1
        ? t("xray.room.device.hub_one")
        : t("xray.room.device.hub_many", { count: behind }),
    );
  }
  return sentences.join(" ");
});
</script>

<template>
  <button
    type="button"
    class="xray-node absolute -translate-x-1/2"
    :style="{
      left: `${tile.x}px`,
      top: `${tile.y - 30}px`,
      width: `${TILE_WIDTH - 4}px`,
    }"
    :data-mark="device.mark"
    :data-twin="device.integrations > 1 || undefined"
    :aria-pressed="open"
    :data-faded="faded || undefined"
    :aria-label="label"
    data-xray-device
    @click="$emit('select')"
  >
    <span class="xray-node-box" aria-hidden="true">
      <UIcon
        :name="deviceIcon({ ...device.device, kind: device.kind })"
        class="size-6"
      />
      <span
        v-if="device.mark === 'unreachable'"
        class="xray-badge"
        data-tone="bad"
      >
        <UIcon name="i-mdi-lan-disconnect" class="size-3" />
      </span>
      <span
        v-else-if="device.mark === 'low'"
        class="xray-badge"
        data-tone="warn"
      >
        <UIcon name="i-mdi-battery-alert-variant-outline" class="size-3" />
      </span>
    </span>
    <!-- Wraps, never cut: the room grows its tiles for the longest name. -->
    <span class="xray-node-name" data-wrap aria-hidden="true">{{
      device.name
    }}</span>
    <span v-if="sub" class="xray-node-sub" aria-hidden="true">{{ sub }}</span>
  </button>
</template>
