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
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { SAVE_AFTER, useSpookSettings } from "../composables/settings";
import { useStrings } from "../composables/strings";

const t = useStrings();
const toast = useToast();
const { settings, problem, busy, update } = useSpookSettings();

// What the field shows. Follows Spook, unless an edit is not saved yet.
const level = ref<number>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

// Counts every edit of the field, and notes the newest one that is saved,
// or given up on. In between, the field holds what somebody typed, and
// nothing that comes back from Home Assistant overwrites it.
let edits = 0;
let settled = 0;

// Saves go one after the other: each compares with what Home Assistant
// holds once the one before it is done, not with what it held before.
let saving: Promise<void> = Promise.resolve();

// The page went: a save that is asked too early is not asked again.
let gone = false;

watch(
  () => settings.value?.low_battery_level,
  (saved) => {
    if (settled === edits) {
      level.value = saved;
    }
  },
  { immediate: true },
);

const saveEdit = async (edit: number) => {
  // A newer edit came in meanwhile. It has a save of its own on the way.
  if (edit !== edits) {
    settled = Math.max(settled, edit);
    return;
  }

  const wanted = level.value;
  if (
    wanted !== undefined &&
    Number.isInteger(wanted) &&
    wanted !== settings.value?.low_battery_level
  ) {
    try {
      await update({ low_battery_level: wanted });
    } catch (error) {
      // Spook reloads, or Home Assistant starts: it is not refused, only
      // asked too early. The edit stays, and is saved again in a moment,
      // unless somebody typed again meanwhile or the page went.
      if (problemOf(error) === "not_loaded") {
        if (!gone && edit === edits) {
          clearTimeout(saveTimer);
          saveTimer = setTimeout(() => void save(), RETRY_AFTER);
        }
        return;
      }

      toast.add({
        color: "error",
        icon: "i-mdi-alert-circle-outline",
        title: t("settings_page.batteries.refused"),
        description: (error as { message?: string } | undefined)?.message,
      });
    }
  }

  settled = Math.max(settled, edit);
  // Saved, refused, or nothing to save: the field shows what Spook goes by,
  // unless somebody typed again meanwhile.
  if (edit === edits) {
    level.value = settings.value?.low_battery_level;
  }
};

const save = (): Promise<void> => {
  saveTimer = undefined;
  const edit = edits;
  saving = saving.then(() => saveEdit(edit));
  return saving;
};

const changed = (value: number | null | undefined) => {
  edits++;
  level.value = value ?? undefined;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), SAVE_AFTER);
};

// The field takes what was typed only on Enter, or once it loses focus.
// Somebody who types 35 and waits means 35 too: a whole number in range is
// a change as it is typed. Anything else waits for the field to take it.
const typed = (event: Event) => {
  const text = (event.target as HTMLInputElement | null)?.value.trim() ?? "";
  const value = /^\d{1,3}$/.test(text) ? Number(text) : undefined;

  // Not a level, like an empty field or 0: whatever was typed before it is
  // no longer meant. A save still waiting for it is called off, and one
  // already in line behind another steps aside, as for any newer edit. The
  // field takes it, or puts the level back, on Enter or once it loses focus.
  if (
    value === undefined ||
    value < LOW_BATTERY_LEVEL_MIN ||
    value > LOW_BATTERY_LEVEL_MAX
  ) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    edits++;
    return;
  }

  // Also the same number again: typed away and back, it was called off,
  // and is meant once more. A save of the level Spook holds sends nothing.
  changed(value);
};

// Left before the moment was over: what was typed is still meant.
onScopeDispose(() => {
  gone = true;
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
          @input="typed"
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
