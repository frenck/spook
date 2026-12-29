<script setup lang="ts">
/**
 * One of Spook's own settings that is one of a few choices: what it is, a
 * select with its choices, and under it what the picked one means.
 *
 * Saved the moment it is picked, in line with every other save of the
 * page. The select shows what Spook holds, never what the page hoped for:
 * a save that is refused leaves it where it was. A save that came too
 * early, while Spook reloads, is asked again in a moment.
 */
import type {
  SpookChoiceSettings,
  SpookSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { SETTING_CHOICES } from "@spook/shared/websocket/settings-update";
import { computed, onScopeDispose, ref } from "vue";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { inLine } from "../composables/settings";
import { useStrings } from "../composables/strings";

type Setting = keyof SpookChoiceSettings;

const props = defineProps<{
  setting: Setting;
  /** What Spook holds now. */
  saved: SpookChoiceSettings[Setting];
  name: string;
  description: string;
  /**
   * Where the words of each choice are: its label under `<strings>.<choice>`,
   * and what it means under `<strings>.<choice>_note`.
   */
  strings: string;
  /** Changes settings, and resolves once Home Assistant answered. */
  update: (changes: Partial<SpookSettings>) => Promise<void>;
}>();

const t = useStrings();
const toast = useToast();

const id = computed(() => `spook-setting-${props.setting}`);

const items = computed(() =>
  SETTING_CHOICES[props.setting].map((choice) => ({
    label: t(`${props.strings}.${choice}`),
    value: choice,
  })),
);

// A save of this select is on its way. It waits for the answer.
const saving = ref(false);

// The page went: a save that is asked too early is not asked again.
let gone = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

const pick = async (choice: SpookChoiceSettings[Setting]) => {
  saving.value = true;
  try {
    await inLine(() => props.update({ [props.setting]: choice }));
  } catch (error) {
    // Spook reloads, or Home Assistant starts: it is not refused, only
    // asked too early. The select keeps waiting, and the pick is saved
    // again in a moment, unless the page went.
    if (problemOf(error) === "not_loaded") {
      if (!gone) {
        retryTimer = setTimeout(() => void pick(choice), RETRY_AFTER);
        return;
      }
    } else {
      toast.add({
        color: "error",
        icon: "i-mdi-alert-circle-outline",
        title: t("settings_page.refused_choice"),
        description: (error as { message?: string } | undefined)?.message,
      });
    }
  }

  saving.value = false;
};

onScopeDispose(() => {
  gone = true;
  clearTimeout(retryTimer);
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
      <p :id="`${id}-description`" class="text-[13px]/snug text-muted">
        {{ description }}
      </p>
      <!-- What the choice that is picked means, so nobody has to open the
           select to find out. -->
      <p
        :id="`${id}-note`"
        class="mt-1 text-[13px]/snug text-dimmed"
        aria-live="polite"
        data-choice-note
      >
        {{ t(`${strings}.${saved}_note`) }}
      </p>
    </div>

    <USelect
      :id="id"
      :model-value="saved"
      :items="items"
      :loading="saving"
      loading-icon="i-mdi-loading"
      :disabled="saving"
      :aria-describedby="`${id}-description ${id}-note`"
      trailing-icon="i-mdi-chevron-down"
      selected-icon="i-mdi-check"
      size="sm"
      class="w-64 shrink-0"
      @update:model-value="
        (choice: SpookChoiceSettings[Setting]) => pick(choice)
      "
    />
  </div>
</template>
