<script setup lang="ts">
/**
 * Code editor, on the Settings page: whether Spook helps in the code editor
 * of Home Assistant. For the signed in user alone, kept in Home Assistant's
 * store of each user. Spook's dashboard bundle reads it, and does nothing
 * in the editor while it is off.
 *
 * Saved the moment it is flipped. The switch shows what is kept, never what
 * the page hoped for: a save that is refused leaves it where it was.
 */
import { codeEditorOn } from "@spook/shared/user-data";
import { computed, ref } from "vue";
import PanelCard from "./PanelCard.vue";
import { useStrings } from "../composables/strings";
import { useSpookUserData } from "../composables/user-data";

const t = useStrings();
const toast = useToast();
const { data, failed, save } = useSpookUserData();

const ID = "spook-setting-code-editor";

const on = computed(() => (data.value ? codeEditorOn(data.value) : true));
const saving = ref(false);

const flip = async (enabled: boolean) => {
  saving.value = true;
  try {
    await save({ code_editor: enabled });
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.code_editor.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
  saving.value = false;
};
</script>

<template>
  <PanelCard
    :title="t('settings_page.code_editor.title')"
    icon="i-mdi-code-braces"
    data-code-editor
  >
    <div class="flex gap-6 px-4 py-3.5 sm:px-5" data-user-setting="code_editor">
      <div class="min-w-0 flex-1">
        <label
          :for="ID"
          class="mb-0.5 block text-sm font-medium text-highlighted"
        >
          {{ t("settings_page.code_editor.help.name") }}
        </label>
        <p :id="`${ID}-description`" class="text-[13px]/snug text-muted">
          {{ t("settings_page.code_editor.help.description") }}
        </p>
      </div>

      <div class="flex shrink-0 items-start gap-2">
        <span
          class="mt-0.5 hidden min-w-6.5 text-right text-xs sm:inline"
          :class="on ? 'text-primary' : 'text-dimmed'"
          aria-hidden="true"
        >
          {{ on ? t("rules_page.on") : t("rules_page.off") }}
        </span>
        <!-- Not before Home Assistant answered: a flip then would save
             over what it keeps without knowing it. -->
        <USwitch
          :id="ID"
          :model-value="on"
          :loading="saving || (!data && !failed)"
          loading-icon="i-mdi-loading"
          :disabled="saving || !data"
          :aria-describedby="`${ID}-description`"
          class="mt-0.5"
          @update:model-value="flip"
        />
      </div>
    </div>
  </PanelCard>
</template>
