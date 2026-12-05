<script setup lang="ts">
/**
 * Adds a sidebar shortcut, or changes or removes one. A ready-made page
 * fills in all of it; any other page goes by its path, the way the address
 * bar shows it.
 *
 * Spook checks the path. Why it refuses one shows under the field, not in a
 * toast: it is something to fix right there.
 */
import type { SpookSidebarShortcutFields } from "@spook/shared/websocket/sidebar-shortcuts-create";
import type {
  SpookSidebarPathProblem,
  SpookSidebarShortcut,
} from "@spook/shared/websocket/sidebar-shortcuts-list";
import { computed, ref, watch } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import {
  isIcon,
  normalizePath,
  shortcutTargets,
  type ShortcutTarget,
} from "../sidebar";
import IconPicker from "./IconPicker.vue";

const props = defineProps<{
  /** The shortcut to change, or undefined to add one. */
  shortcut: SpookSidebarShortcut | undefined;
  /**
   * Whether a change is on its way to Home Assistant, or waits to be sent
   * again. The fields hold still meanwhile: what is sent is what they show.
   */
  busy: boolean;
  /** The path Spook refused the last time, and why. */
  refusal: { path: string; problem: SpookSidebarPathProblem } | undefined;
}>();
const emit = defineEmits<{
  save: [fields: SpookSidebarShortcutFields];
  remove: [];
}>();
const open = defineModel<boolean>("open", { required: true });

const hass = useHass();
const t = useStrings();

const title = ref("");
const icon = ref("");
const path = ref("");
// Admin only to start with: most pages worth a shortcut are under
// Settings, which only an administrator can open.
const requireAdmin = ref(true);

watch(
  () => [open.value, props.shortcut] as const,
  ([isOpen, shortcut]) => {
    if (!isOpen) {
      return;
    }
    title.value = shortcut?.title ?? "";
    icon.value = shortcut?.icon ?? "";
    path.value = shortcut ? `/${shortcut.path}` : "";
    requireAdmin.value = shortcut?.require_admin ?? true;
  },
  { immediate: true },
);

const targets = computed(() => shortcutTargets(hass.value));

const picked = computed(() =>
  targets.value.find((target) => target.path === normalizePath(path.value)),
);

const pick = (target: ShortcutTarget) => {
  path.value = `/${target.path}`;
  title.value = t(`sidebar_page.targets.${target.key}`);
  icon.value = target.icon;
};

const iconInvalid = computed(
  () => icon.value.trim() !== "" && !isIcon(icon.value.trim()),
);

// Whether the icon's menu is open, and what is typed a search: the help
// says it is no icon only once it is a value.
const iconSearching = ref(false);
const iconShownInvalid = computed(
  () => iconInvalid.value && !iconSearching.value,
);

// Shown for as long as the path is the one refused. Typing another one
// clears it.
const problem = computed(() =>
  props.refusal?.path === normalizePath(path.value)
    ? props.refusal.problem
    : undefined,
);

const complete = computed(
  () =>
    title.value.trim() !== "" &&
    isIcon(icon.value.trim()) &&
    normalizePath(path.value) !== "",
);

const save = () => {
  // Enter in a field submits the form too, also while the save button
  // waits for the one before.
  if (props.busy || !complete.value) {
    return;
  }
  emit("save", {
    title: title.value.trim(),
    icon: icon.value.trim(),
    path: normalizePath(path.value),
    require_admin: requireAdmin.value,
  });
};
</script>

<template>
  <UModal
    v-model:open="open"
    :title="
      shortcut
        ? t('sidebar_page.shortcuts.edit_title')
        : t('sidebar_page.shortcuts.add_title')
    "
    :description="t('sidebar_page.shortcuts.dialog_description')"
  >
    <template #body>
      <form
        id="spook-sidebar-shortcut"
        class="flex flex-col gap-4"
        data-shortcut-form
        @submit.prevent="save"
      >
        <div class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("sidebar_page.shortcuts.ready_made") }}
          </span>
          <div class="flex flex-wrap gap-1.5" data-targets>
            <UButton
              v-for="target in targets"
              :key="target.key"
              size="xs"
              :variant="picked?.key === target.key ? 'solid' : 'soft'"
              :color="picked?.key === target.key ? 'primary' : 'neutral'"
              :data-target="target.key"
              :disabled="busy"
              @click="pick(target)"
            >
              {{ t(`sidebar_page.targets.${target.key}`) }}
            </UButton>
          </div>
        </div>

        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("sidebar_page.fields.path") }}
          </span>
          <UInput
            v-model="path"
            placeholder="/config/tools"
            class="font-mono"
            :color="problem ? 'error' : undefined"
            :highlight="problem !== undefined"
            :disabled="busy"
            data-path-field
          />
          <span
            class="text-[12px]"
            :class="problem ? 'text-error' : 'text-muted'"
            data-path-help
          >
            {{
              problem
                ? t(`sidebar_page.shortcuts.problems.${problem}`)
                : t("sidebar_page.shortcuts.path_help")
            }}
          </span>
        </label>

        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("sidebar_page.fields.name") }}
          </span>
          <UInput v-model="title" :disabled="busy" data-name-field />
        </label>

        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("sidebar_page.fields.icon") }}
          </span>
          <IconPicker
            v-model="icon"
            v-model:searching="iconSearching"
            placeholder="mdi:hammer"
            :invalid="iconInvalid"
            :disabled="busy"
            data-icon-field
          />
          <span
            class="text-[12px]"
            :class="iconShownInvalid ? 'text-error' : 'text-muted'"
          >
            {{
              iconShownInvalid
                ? t("sidebar_page.fields.icon_invalid")
                : t("sidebar_page.fields.icon_help")
            }}
          </span>
        </label>

        <div class="flex items-center justify-between gap-3 text-sm">
          <span>
            <span class="block font-medium text-highlighted">
              {{ t("sidebar_page.fields.admin_only") }}
            </span>
            <span class="text-[12px] text-muted">
              {{ t("sidebar_page.fields.admin_only_help") }}
            </span>
          </span>
          <USwitch
            v-model="requireAdmin"
            :aria-label="t('sidebar_page.fields.admin_only')"
            :disabled="busy"
            data-admin-field
          />
        </div>
      </form>
    </template>

    <template #footer>
      <div class="flex w-full flex-wrap justify-between gap-2">
        <UButton
          v-if="shortcut"
          color="error"
          variant="soft"
          icon="i-mdi-delete-outline"
          :disabled="busy"
          data-remove
          @click="emit('remove')"
        >
          {{ t("sidebar_page.shortcuts.remove") }}
        </UButton>
        <span v-else />
        <div class="flex gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            data-cancel
            @click="open = false"
          >
            {{ t("sidebar_page.cancel") }}
          </UButton>
          <UButton
            type="submit"
            form="spook-sidebar-shortcut"
            :loading="busy"
            loading-icon="i-mdi-loading"
            :disabled="busy || !complete"
            data-save
          >
            {{
              shortcut
                ? t("sidebar_page.save")
                : t("sidebar_page.shortcuts.add")
            }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
