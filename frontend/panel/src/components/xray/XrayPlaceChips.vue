<script setup lang="ts">
/**
 * The things one automation or script touches in a room: an icon each,
 * with a mark per role on its corner. Never by colour alone: each mark has
 * its own icon. One it reaches only through an area, floor or label has a
 * dashed outline.
 *
 * Each opens that device under What uses it, the view kept. As tall as
 * `xray-place-layout.ts` says: the same sizes and gaps.
 */
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { deviceIconOf } from "../../xray-area-icons";
import { focusPath } from "../../xray-focus";
import type { PlaceDevice } from "../../xray-place";
import { ROLE_ICONS } from "../../xray-place-words";
import {
  PLACE_CHIP_GAP_X,
  PLACE_CHIP_GAP_Y,
  PLACE_MARK,
  PLACE_MARK_GAP,
  PLACE_MARK_OVERHANG,
} from "../../xray-place-layout";

defineProps<{ devices: readonly PlaceDevice[] }>();
const t = useStrings();
const route = useRoute();

/** The device under What uses it, the view kept. */
const toDevice = (row: PlaceDevice) => ({
  path: focusPath(row.device.id),
  query: { ...keptQuery(route.query), lens: "who_uses" },
});

// Three lights in a room are three of the same icon: each says which one
// it is, and what this does with it.
const labelOf = (row: PlaceDevice) =>
  [
    row.device.name,
    ...row.roles.map((role) => t(`xray.uses.place.row_roles.${role}`)),
    ...(row.stepped ? [t("xray.uses.place.stepped")] : []),
  ].join(". ");
</script>

<template>
  <span
    class="flex flex-wrap"
    :style="{
      columnGap: `${PLACE_CHIP_GAP_X}px`,
      rowGap: `${PLACE_CHIP_GAP_Y}px`,
    }"
  >
    <RouterLink
      v-for="row in devices"
      :key="row.device.id"
      :to="toDevice(row)"
      class="xray-place-chip"
      :data-stepped="row.stepped || undefined"
      :data-xray-place-thing="row.device.id"
      :title="labelOf(row)"
      :aria-label="labelOf(row)"
      draggable="false"
    >
      <UIcon :name="deviceIconOf(row.device)" class="size-4" />
      <span
        v-if="row.roles.length > 0"
        class="xray-place-marks"
        :style="{
          right: `-${PLACE_MARK_OVERHANG}px`,
          gap: `${PLACE_MARK_GAP}px`,
        }"
        aria-hidden="true"
      >
        <span
          v-for="role in row.roles"
          :key="role"
          class="xray-place-mark"
          :style="{ width: `${PLACE_MARK}px`, height: `${PLACE_MARK}px` }"
          :data-role="role"
        >
          <UIcon :name="ROLE_ICONS[role]" class="size-2.5" />
        </span>
      </span>
    </RouterLink>
  </span>
</template>
