<script setup lang="ts">
/**
 * One of Spook's own settings that is a switch: what it is, and its switch.
 *
 * Saved the moment it is flipped, in line with every other save of the
 * page. The switch shows what Spook holds, never what the page hoped for:
 * a save that is refused leaves it where it was. A save that came too
 * early, while Spook reloads, is asked again in a moment.
 */
import type {
  SpookSettings,
  SpookSwitchSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { computed, onScopeDispose, ref, type Component } from "vue";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { inLine } from "../composables/settings";
import { useStrings } from "../composables/strings";

const props = defineProps<{
  setting: keyof SpookSwitchSettings;
  /** What Spook holds now. */
  saved: boolean;
  name: string;
  description: string;
  /** Changes settings, and resolves once Home Assistant answered. */
  update: (changes: Partial<SpookSettings>) => Promise<void>;
  /**
   * An icon in a bubble before the name, for a row that is a card's own: a
   * name like `i-mdi-ghost`, or an icon of Spook's own set.
   */
  icon?: string | Component;
}>();

const t = useStrings();
const toast = useToast();

const id = computed(() => `spook-setting-${props.setting}`);

// A save of this switch is on its way. It waits for the answer.
const saving = ref(false);

// The page went: a save that is asked too early is not asked again.
let gone = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

const flip = async (enabled: boolean) => {
  saving.value = true;
  try {
    await inLine(() => props.update({ [props.setting]: enabled }));
  } catch (error) {
    // Spook reloads, or Home Assistant starts: it is not refused, only
    // asked too early. The switch keeps waiting, and the flip is saved
    // again in a moment, unless the page went.
    if (problemOf(error) === "not_loaded") {
      if (!gone) {
        retryTimer = setTimeout(() => void flip(enabled), RETRY_AFTER);
        return;
      }
    } else {
      toast.add({
        color: "error",
        icon: "i-mdi-alert-circle-outline",
        title: t("settings_page.refused"),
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
    class="flex gap-6 border-b border-muted px-4 py-3.5 last:border-b-0 sm:px-5"
    :data-setting="setting"
  >
    <span
      v-if="icon"
      class="grid size-9 shrink-0 place-items-center rounded-full bg-primary/12 text-primary"
      aria-hidden="true"
    >
      <UIcon :name="icon" class="size-4.5" />
    </span>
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
      <!-- More about the setting, under its description. -->
      <slot />
    </div>

    <div class="flex shrink-0 items-start gap-2">
      <span
        class="mt-0.5 hidden min-w-6.5 text-right font-mono text-[11px] sm:inline"
        :class="saved ? 'text-primary' : 'text-dimmed'"
        aria-hidden="true"
      >
        {{ saved ? t("rules_page.on") : t("rules_page.off") }}
      </span>
      <USwitch
        :id="id"
        :model-value="saved"
        :loading="saving"
        loading-icon="i-mdi-loading"
        :disabled="saving"
        :aria-describedby="`${id}-description`"
        class="mt-0.5"
        @update:model-value="flip"
      />
    </div>
  </div>
</template>
