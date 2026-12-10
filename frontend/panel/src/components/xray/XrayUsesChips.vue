<script setup lang="ts">
/**
 * The things of a room, or of No room yet, in the What uses it lens: an
 * icon each. Used by something is tinted. Used by a lot is filled, with
 * how many places use it on its corner. Found nowhere is a quiet dashed
 * outline: a fact of what I can read, never a warning.
 *
 * As tall as `xray-uses-layout.ts` says: the same sizes and gaps.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { DrawnDevice } from "../../xray";
import type { UsesHome } from "../../xray-uses";
import { CHIP_GAP_X, CHIP_GAP_Y } from "../../xray-uses-layout";
import { thingSentence } from "../../xray-uses-words";

const props = defineProps<{
  devices: readonly DrawnDevice[];
  reading: UsesHome;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

// Three lights in a room are three of the same icon: on hover, each says
// which one it is and what uses it.
const titleOf = (device: DrawnDevice) =>
  t("xray.uses.list.thing", {
    device: device.name,
    said: thingSentence(
      props.reading.things.get(device.id)!,
      language.value,
      t,
    ),
  });
</script>

<template>
  <span
    class="flex flex-wrap"
    :style="{ columnGap: `${CHIP_GAP_X}px`, rowGap: `${CHIP_GAP_Y}px` }"
    aria-hidden="true"
  >
    <span
      v-for="device in devices"
      :key="device.id"
      class="xray-uses-chip"
      :data-use="reading.marks.get(device.id)"
      :data-xray-uses-thing="device.id"
      :title="titleOf(device)"
    >
      <UIcon :name="reading.things.get(device.id)!.icon" class="size-3.5" />
      <span
        v-if="reading.marks.get(device.id) === 'lots'"
        class="xray-uses-badge"
        data-xray-uses-count
      >
        {{ reading.things.get(device.id)!.places }}
      </span>
    </span>
  </span>
</template>
