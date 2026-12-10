<script setup lang="ts">
/**
 * Outside, on the Settings page: which floors and areas of the home are
 * outside, like the garden, the porch or the shed. For everybody who uses
 * the home.
 *
 * A card per floor, in Home Assistant's order, with the floor's switch in
 * its head and its areas below. The areas on no floor come last, in a card
 * of their own. A floor marks all its areas: an area on a floor that is
 * outside shows its switch on, and held there by the floor.
 *
 * Saved the moment a switch is flipped. A switch shows what Spook holds,
 * never what the page hoped for: a save that is refused leaves it where it
 * was.
 */
import type { SpookPlaceKind } from "@spook/shared/websocket/places-update";
import { computed } from "vue";
import { areaIcon } from "../area-icons";
import PanelCard from "./PanelCard.vue";
import XrayIcon from "./xray/XrayIcon.vue";
import { placeKey, useSpookPlaces } from "../composables/places";
import { useStrings } from "../composables/strings";
import { groupPlaces, outsideByFloor } from "../places";
import { floorIcon } from "../xray-list";

const t = useStrings();
const toast = useToast();
const { places, problem, busy, setOutside } = useSpookPlaces();

const groups = computed(() => (places.value ? groupPlaces(places.value) : []));

const flip = async (
  kind: SpookPlaceKind,
  placeId: string,
  outside: boolean,
) => {
  try {
    await setOutside(kind, placeId, outside);
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`settings_page.outside.problems.${problem}`)"
      data-problem
    />

    <div
      v-else-if="places && groups.length === 0"
      class="rounded-lg border border-default bg-default px-5 py-6 text-center text-[13px] text-muted shadow-xs"
      data-outside-empty
    >
      {{ t("settings_page.outside.empty") }}
    </div>

    <PanelCard
      v-for="group in groups"
      :key="group.floor?.id ?? ''"
      :title="group.floor?.name ?? t('settings_page.outside.no_floor')"
      :icon="
        group.floor
          ? floorIcon(group.floor.level, undefined)
          : 'i-mdi-floor-plan'
      "
      :data-outside-group="group.floor?.id ?? ''"
    >
      <template v-if="group.floor" #aside>
        <label class="flex items-center gap-2 text-xs text-muted">
          <span aria-hidden="true">{{ t("settings_page.outside.floor") }}</span>
          <USwitch
            :model-value="group.floor.outside"
            :loading="busy.has(placeKey('floor', group.floor.id))"
            loading-icon="i-mdi-loading"
            :disabled="busy.has(placeKey('floor', group.floor.id))"
            :aria-label="
              t('settings_page.outside.floor_label', {
                floor: group.floor.name,
              })
            "
            :data-outside-floor="group.floor.id"
            @update:model-value="flip('floor', group.floor.id, $event)"
          />
        </label>
      </template>

      <p
        v-if="group.areas.length === 0"
        class="px-4 py-3 text-[13px] text-dimmed sm:px-5"
        data-outside-no-areas
      >
        {{ t("settings_page.outside.no_areas") }}
      </p>

      <ul v-else class="divide-y divide-muted">
        <li
          v-for="area in group.areas"
          :key="area.id"
          class="flex items-center gap-3 px-4 py-2.5 sm:px-5"
          :data-outside-area="area.id"
        >
          <XrayIcon
            :name="areaIcon(area.icon)"
            class="size-4.5 shrink-0 text-muted"
          />
          <div class="min-w-0 flex-1">
            <span
              :id="`spook-outside-${area.id}`"
              class="block truncate text-sm text-highlighted"
            >
              {{ area.name }}
            </span>
            <span
              v-if="outsideByFloor(area)"
              :id="`spook-outside-${area.id}-why`"
              class="block text-xs text-muted"
              data-outside-by-floor
            >
              {{ t("settings_page.outside.by_floor") }}
            </span>
          </div>
          <USwitch
            :model-value="area.outside"
            :loading="busy.has(placeKey('area', area.id))"
            loading-icon="i-mdi-loading"
            :disabled="
              outsideByFloor(area) || busy.has(placeKey('area', area.id))
            "
            :aria-label="
              t('settings_page.outside.area_label', { area: area.name })
            "
            :aria-describedby="
              outsideByFloor(area) ? `spook-outside-${area.id}-why` : undefined
            "
            @update:model-value="flip('area', area.id, $event)"
          />
        </li>
      </ul>
    </PanelCard>
  </div>
</template>
