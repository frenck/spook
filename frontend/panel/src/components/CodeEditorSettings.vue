<script setup lang="ts">
/**
 * Code editor, on the Settings page: whether Spook helps in the code editor
 * of Home Assistant, and the theme and light or dark of the editor. For the
 * signed in user alone, kept in Home Assistant's store of each user.
 * Spook's dashboard bundle reads it, and does nothing in the editor while
 * it is off.
 *
 * Under those, a preview: Home Assistant's own code editor, where every
 * change shows right away. Then a switch for each part of that help that
 * shows up by itself, in groups.
 *
 * Saved the moment it is changed. The fields show what is kept, never what
 * the page hoped for: a save that is refused leaves them where they were.
 */
import {
  type CodeEditorPart,
  codeEditorMode,
  codeEditorOn,
  codeEditorPartKey,
  codeEditorPartOn,
  codeEditorTheme,
  DEFAULT_THEME,
  type SpookUserData,
} from "@spook/shared/user-data";
import { computed, ref } from "vue";
import CodeEditorPreview from "./CodeEditorPreview.vue";
import PanelCard from "./PanelCard.vue";
import { useStrings } from "../composables/strings";
import { useSpookUserData } from "../composables/user-data";
import { useHass } from "../hass";

const t = useStrings();
const hass = useHass();
const toast = useToast();
const { data, failed, save } = useSpookUserData();

const ID = "spook-setting-code-editor";

// "Same as Home Assistant" is no value that is kept, and a select item
// needs one. Not a name a theme gets by accident.
const SAME = "__same__";

const on = computed(() => (data.value ? codeEditorOn(data.value) : true));

// The parts, in the groups the page shows them in. Each group has a title
// and a line of its own; each part a name and a description.
const GROUPS: { key: string; parts: CodeEditorPart[] }[] = [
  {
    key: "names",
    parts: [
      "entity_names",
      "area_names",
      "device_names",
      "floor_names",
      "label_names",
    ],
  },
  { key: "previews", parts: ["icon_previews", "color_previews"] },
  { key: "checks", parts: ["template_checks"] },
  { key: "live", parts: ["live_triggers"] },
];

const partOn = (part: CodeEditorPart) =>
  data.value ? codeEditorPartOn(data.value, part) : true;
const saving = ref(false);

// A theme that went is no choice any more: the editor follows the page
// again, so the field says that.
const installedThemes = computed(() =>
  Object.keys(hass.value.themes.themes ?? {}).sort((a, b) =>
    a.localeCompare(b),
  ),
);

const theme = computed(() => {
  const name = data.value ? codeEditorTheme(data.value) : undefined;
  return name === DEFAULT_THEME || installedThemes.value.includes(name ?? "")
    ? name!
    : SAME;
});

const mode = computed(
  () => (data.value ? codeEditorMode(data.value) : undefined) ?? SAME,
);

const themeItems = computed(() => [
  { label: t("settings_page.code_editor.theme.same"), value: SAME },
  { label: t("settings_page.code_editor.theme.default"), value: DEFAULT_THEME },
  ...installedThemes.value.map((name) => ({ label: name, value: name })),
]);

const modeItems = computed(() => [
  { label: t("settings_page.code_editor.mode.same"), value: SAME },
  { label: t("settings_page.code_editor.mode.light"), value: "light" },
  { label: t("settings_page.code_editor.mode.dark"), value: "dark" },
]);

const keep = async (changes: SpookUserData) => {
  saving.value = true;
  try {
    await save(changes);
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

const flip = (enabled: boolean) => keep({ code_editor: enabled });

// Switched back on, a part is kept as nothing: on is the default.
const flipPart = (part: CodeEditorPart, enabled: boolean) =>
  keep({ [codeEditorPartKey(part)]: enabled ? undefined : false });

// "Same as Home Assistant" is kept as nothing: a missing value follows the
// page, today and when the default changes.
const pickTheme = (value: string) =>
  keep({ code_editor_theme: value === SAME ? undefined : value });

const pickMode = (value: string) =>
  keep({
    code_editor_mode: value === "light" || value === "dark" ? value : undefined,
  });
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

    <!-- Switched off, Spook leaves the editor alone, its colours too. -->
    <div
      class="flex flex-col gap-3 border-t border-muted px-4 py-3.5 sm:flex-row sm:items-start sm:gap-6 sm:px-5"
      data-user-setting="code_editor_theme"
    >
      <div class="min-w-0 flex-1">
        <label
          :for="`${ID}-theme`"
          class="mb-0.5 block text-sm font-medium text-highlighted"
        >
          {{ t("settings_page.code_editor.theme.name") }}
        </label>
        <p :id="`${ID}-theme-description`" class="text-[13px]/snug text-muted">
          {{ t("settings_page.code_editor.theme.description") }}
        </p>
      </div>

      <USelect
        :id="`${ID}-theme`"
        :model-value="theme"
        :items="themeItems"
        :disabled="saving || !data || !on"
        :aria-describedby="`${ID}-theme-description`"
        trailing-icon="i-mdi-chevron-down"
        selected-icon="i-mdi-check"
        size="sm"
        class="w-56 shrink-0"
        @update:model-value="(value: string) => pickTheme(value)"
      />
    </div>

    <div
      class="flex flex-col gap-3 border-t border-muted px-4 py-3.5 sm:flex-row sm:items-start sm:gap-6 sm:px-5"
      data-user-setting="code_editor_mode"
    >
      <div class="min-w-0 flex-1">
        <label
          :for="`${ID}-mode`"
          class="mb-0.5 block text-sm font-medium text-highlighted"
        >
          {{ t("settings_page.code_editor.mode.name") }}
        </label>
        <p :id="`${ID}-mode-description`" class="text-[13px]/snug text-muted">
          {{ t("settings_page.code_editor.mode.description") }}
        </p>
      </div>

      <USelect
        :id="`${ID}-mode`"
        :model-value="mode"
        :items="modeItems"
        :disabled="saving || !data || !on"
        :aria-describedby="`${ID}-mode-description`"
        trailing-icon="i-mdi-chevron-down"
        selected-icon="i-mdi-check"
        size="sm"
        class="w-56 shrink-0"
        @update:model-value="(value: string) => pickMode(value)"
      />
    </div>

    <!-- Right under the theme and mode, so a pick shows at once, and
           above the switches it shows the effect of. -->
    <CodeEditorPreview />

    <div
      v-for="group in GROUPS"
      :key="group.key"
      class="border-t border-muted"
      :data-code-editor-group="group.key"
    >
      <div class="px-4 pt-3.5 sm:px-5">
        <h3 class="text-xs font-semibold text-muted">
          {{ t(`settings_page.code_editor.groups.${group.key}.title`) }}
        </h3>
        <p class="text-[13px]/snug text-muted">
          {{ t(`settings_page.code_editor.groups.${group.key}.description`) }}
        </p>
      </div>

      <div
        v-for="part in group.parts"
        :key="part"
        class="flex gap-6 px-4 py-3 sm:px-5"
        :data-user-setting="codeEditorPartKey(part)"
      >
        <div class="min-w-0 flex-1">
          <label
            :for="`${ID}-${part}`"
            class="mb-0.5 block text-sm font-medium text-highlighted"
          >
            {{ t(`settings_page.code_editor.parts.${part}.name`) }}
          </label>
          <p
            :id="`${ID}-${part}-description`"
            class="text-[13px]/snug text-muted"
          >
            {{ t(`settings_page.code_editor.parts.${part}.description`) }}
          </p>
          <!-- The marks follow an automation that runs: the preview has
               none, so it cannot show them. Said rather than faked. -->
          <p
            v-if="part === 'live_triggers'"
            class="mt-1 text-[13px]/snug text-dimmed"
            data-code-editor-live-note
          >
            {{ t("settings_page.code_editor.parts.live_triggers.note") }}
          </p>
        </div>

        <div class="flex shrink-0 items-start gap-2">
          <span
            class="mt-0.5 hidden min-w-6.5 text-right text-xs sm:inline"
            :class="on && partOn(part) ? 'text-primary' : 'text-dimmed'"
            aria-hidden="true"
          >
            {{ partOn(part) ? t("rules_page.on") : t("rules_page.off") }}
          </span>
          <USwitch
            :id="`${ID}-${part}`"
            :model-value="partOn(part)"
            :disabled="saving || !data || !on"
            :aria-describedby="`${ID}-${part}-description`"
            class="mt-0.5"
            @update:model-value="(enabled: boolean) => flipPart(part, enabled)"
          />
        </div>
      </div>
    </div>
  </PanelCard>
</template>
