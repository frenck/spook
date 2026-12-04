<script setup lang="ts">
/**
 * One of Spook's own settings that is a whole number: what it is, and its
 * field.
 *
 * Saved once the field takes it, on Enter or when it loses focus, and a
 * moment after the last step of its buttons: ten steps up are one save.
 * Every save of the page waits its turn, also one of an earlier visit to
 * it, and what comes back never overwrites an edit that is newer.
 */
import type {
  SpookNumberSettings,
  SpookSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { SETTING_LIMITS } from "@spook/shared/websocket/settings-update";
import { computed, onScopeDispose, ref, watch } from "vue";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { inLine, lastKnown, SAVE_AFTER } from "../composables/settings";
import { useStrings } from "../composables/strings";

const props = defineProps<{
  setting: keyof SpookNumberSettings;
  /** What Spook holds now. */
  saved: number;
  name: string;
  description: string;
  /** What the number counts, after the field, like `%` or `days`. */
  unit: string;
  /** Changes settings, and resolves once Home Assistant answered. */
  update: (changes: Partial<SpookSettings>) => Promise<void>;
  /** What Spook holds, and how many events told it, read right now. */
  heard: () => { settings: SpookSettings | undefined; events: number };
}>();

const t = useStrings();
const toast = useToast();

const limits = computed(() => SETTING_LIMITS[props.setting]);
const id = computed(() => `spook-setting-${props.setting}`);

// A save of this field is on its way.
const saving = ref(false);

// What the field shows. Follows Spook, unless an edit is not saved yet.
const draft = ref<number>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

// Counts every edit of the field, and notes the newest one that is saved,
// or given up on. In between, the field holds what somebody typed, and
// nothing that comes back from Home Assistant overwrites it.
let edits = 0;
let settled = 0;

// The page went: a save that is asked too early is not asked again.
let gone = false;

// What Spook holds, as far as this row knows: what it was told, and what
// a save of its own just set. Its own, not `saved`: once the page is gone,
// that is not told anything any more, while a save in line still compares.
let held = props.saved;

watch(
  () => props.saved,
  (saved) => {
    held = saved;
    if (settled === edits) {
      draft.value = saved;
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

  // Compared with the newest word of any page: a save of an earlier visit
  // may have landed while this page was gone too, and nothing told it.
  const current = lastKnown(props.setting) ?? held;
  const wanted = draft.value;
  if (wanted !== undefined && Number.isInteger(wanted) && wanted !== current) {
    saving.value = true;
    const before = props.heard().events;
    try {
      await props.update({ [props.setting]: wanted });
      // Saved, so that is what Spook holds now. Unless an event came in
      // meanwhile: that one says it, like another administrator's change,
      // also one that put back the very value this one started from.
      const now = props.heard();
      held =
        now.events === before
          ? wanted
          : (now.settings?.[props.setting] ?? held);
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
        title: t("settings_page.own.refused"),
        description: (error as { message?: string } | undefined)?.message,
      });
    } finally {
      saving.value = false;
    }
  }

  settled = Math.max(settled, edit);
  // Saved, refused, or nothing to save: the field shows what Spook goes by,
  // unless somebody typed again meanwhile.
  if (edit === edits) {
    draft.value = held;
  }
};

// In line with every other save of the page, also one of an earlier visit
// to it: each compares with what Home Assistant holds once the one before
// it is done, and none overtakes a newer one.
const save = (): Promise<void> => {
  saveTimer = undefined;
  const edit = edits;
  return inLine(() => saveEdit(edit));
};

const changed = (value: number | null | undefined) => {
  edits++;
  draft.value = value ?? undefined;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), SAVE_AFTER);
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
  <div
    class="flex flex-col gap-3 border-b border-muted px-4 py-3.5 last:border-b-0 sm:flex-row sm:items-start sm:gap-6 sm:px-5"
    :data-setting="setting"
  >
    <div class="min-w-0 flex-1">
      <label
        :for="id"
        class="mb-0.5 block text-sm font-medium text-highlighted"
      >
        {{ name }}
      </label>
      <p class="text-[13px]/snug text-muted">{{ description }}</p>
    </div>

    <div class="flex shrink-0 items-center gap-2">
      <UInputNumber
        :id="id"
        :model-value="draft"
        :min="limits.lowest"
        :max="limits.highest"
        :step="1"
        :format-options="{ maximumFractionDigits: 0 }"
        size="sm"
        class="w-32"
        :aria-describedby="`${id}-unit`"
        @update:model-value="changed"
      />
      <!-- Read out with the field, so the number has its unit there too.
           One width for every unit, so the fields line up row under row. -->
      <span :id="`${id}-unit`" class="w-20 text-sm break-words text-muted">{{
        unit
      }}</span>
      <UIcon
        name="i-mdi-loading"
        class="size-4 animate-spin text-dimmed"
        :class="{ invisible: !saving }"
        data-saving
      />
    </div>
  </div>
</template>
