<script setup lang="ts">
/**
 * One of Spook's own settings that is a switch: what it is, and its switch.
 *
 * Saved the moment it is flipped, in line with every other save of the
 * page. The switch shows what Spook holds, never what the page hoped for:
 * a save that is refused leaves it where it was.
 */
import type {
  SpookSettings,
  SpookSwitchSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { computed, ref } from "vue";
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
}>();

const t = useStrings();
const toast = useToast();

const id = computed(() => `spook-setting-${props.setting}`);

// A save of this switch is on its way. It waits for the answer.
const saving = ref(false);

const flip = async (enabled: boolean) => {
  saving.value = true;
  try {
    await inLine(() => props.update({ [props.setting]: enabled }));
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <div
    class="flex gap-6 border-b border-muted px-4 py-3.5 last:border-b-0 sm:px-5"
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
