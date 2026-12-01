<script setup lang="ts">
/**
 * The level a battery counts as low at: for Spook's happiness, and for the
 * batteries card and badge without a threshold of their own. One number,
 * so they agree.
 *
 * Saved a moment after the last change, not on every step: typing 35 is
 * not a 3 first.
 */
import {
  LOW_BATTERY_LEVEL_MAX,
  LOW_BATTERY_LEVEL_MIN,
} from "@spook/shared/websocket/settings-update";
import { onScopeDispose, ref, watch } from "vue";
import PanelCard from "./PanelCard.vue";
import { SAVE_AFTER, useSpookSettings } from "../composables/settings";
import { useStrings } from "../composables/strings";

const t = useStrings();
const toast = useToast();
const { settings, problem, busy, update } = useSpookSettings();

// What the field shows. Follows Spook, unless a change waits to be saved.
const level = ref<number>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => settings.value?.low_battery_level,
  (saved) => {
    if (saveTimer === undefined) {
      level.value = saved;
    }
  },
  { immediate: true },
);

const save = async () => {
  saveTimer = undefined;
  const wanted = level.value;
  if (
    wanted === undefined ||
    !Number.isInteger(wanted) ||
    wanted === settings.value?.low_battery_level
  ) {
    level.value = settings.value?.low_battery_level;
    return;
  }

  try {
    await update({ low_battery_level: wanted });
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.batteries.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
    level.value = settings.value?.low_battery_level;
  }
};

const changed = (value: number | null | undefined) => {
  level.value = value ?? undefined;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), SAVE_AFTER);
};

// Left before the moment was over: what was typed is still meant.
onScopeDispose(() => {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer);
    void save();
  }
});
</script>

<template>
  <PanelCard
    :title="t('settings_page.batteries.title')"
    icon="i-mdi-battery-alert-variant-outline"
    data-batteries
  >
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`settings_page.batteries.problems.${problem}`)"
      class="rounded-none"
      data-problem
    />

    <div
      v-else-if="settings"
      class="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:gap-6 sm:px-5"
    >
      <div class="min-w-0 flex-1">
        <label
          for="spook-low-battery-level"
          class="mb-0.5 block text-sm font-medium text-highlighted"
        >
          {{ t("settings_page.batteries.level.name") }}
        </label>
        <p class="text-[13px]/snug text-muted">
          {{ t("settings_page.batteries.level.description") }}
        </p>
        <div class="mt-1 font-mono text-[11px] text-dimmed">
          low_battery_level
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <UInputNumber
          id="spook-low-battery-level"
          :model-value="level"
          :min="LOW_BATTERY_LEVEL_MIN"
          :max="LOW_BATTERY_LEVEL_MAX"
          :step="1"
          :format-options="{ maximumFractionDigits: 0 }"
          size="sm"
          class="w-32"
          data-level
          @update:model-value="changed"
        />
        <span class="text-sm text-muted" aria-hidden="true">%</span>
        <UIcon
          name="i-mdi-loading"
          class="size-4 animate-spin text-dimmed"
          :class="{ invisible: !busy }"
          data-saving
        />
      </div>
    </div>
  </PanelCard>
</template>
