<script setup lang="ts">
/**
 * The preview of the code editor, on the Settings page: Home Assistant's
 * own code editor, with a short automation made of what this home has.
 * Spook's dashboard bundle enriches it like any other editor, so a flip
 * of a switch, a theme or a mode shows in it right away.
 *
 * A sandbox: what somebody types in it is never saved, and Reset puts the
 * sample back. Where Home Assistant has no code editor to hand over, like
 * outside Home Assistant, the preview is not there at all.
 */
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { codeEditorSample, type SampleLabel } from "../code-editor-sample";
import {
  bridgeContexts,
  type CodeEditorElement,
  createCodeEditor,
  loadCodeEditor,
  pageVariables,
} from "../home-assistant-code-editor";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";

const t = useStrings();
const hass = useHass();

const holder = ref<HTMLElement>();
const editor = shallowRef<CodeEditorElement>();
let labels: SampleLabel[] = [];
let gone = false;
let unbridge = () => {};

const sample = () =>
  codeEditorSample(
    hass.value,
    labels,
    t("settings_page.code_editor.preview.alias"),
  );

// Home Assistant's colours, as its page has them now. Spook's own theme
// of the editor goes on the editor itself, and wins over these.
const variables = shallowRef<Record<string, string>>({});
const followPage = () => {
  // After Home Assistant put the new theme on its page.
  requestAnimationFrame(() => {
    variables.value = pageVariables();
  });
};
// The theme a user picks in their profile is no part of `themes`: Home
// Assistant hands it over on its own.
watch(
  () => [
    hass.value.themes,
    (hass.value as { selectedTheme?: unknown }).selectedTheme,
  ],
  followPage,
);

onMounted(async () => {
  if (!(await loadCodeEditor()) || gone) {
    return;
  }

  // Labels are no part of `hass`. Without them, the sample has no label.
  try {
    labels = await hass.value.callWS<SampleLabel[]>({
      type: "config/label_registry/list",
    });
  } catch {
    labels = [];
  }

  const created = createCodeEditor();
  if (!created || gone || !holder.value) {
    return;
  }

  // Like Home Assistant's own YAML editor, without a full screen: that
  // would only fill the panel. The sample fits its width, so no wrapping:
  // a line that wraps hides where a name behind an ID belongs.
  Object.assign(created, {
    mode: "yaml",
    hass: hass.value,
    autocompleteEntities: true,
    autocompleteIcons: true,
    disableFullscreen: true,
    value: sample(),
  });
  // The sample is an automation. Without this, the template checks go by
  // the path of the page, and take Spook's panel for a dashboard.
  created.dataset.spookCheckKind = "automation";
  variables.value = pageVariables();
  // Before it connects: the editor asks for Home Assistant's states and
  // registries the moment it does.
  unbridge = bridgeContexts(created);
  holder.value.append(created);
  editor.value = created;
});

watch(hass, (now) => {
  if (editor.value) {
    editor.value.hass = now;
  }
});

// Home Assistant can drop the panel's frame without the panel unmounting.
// Its document is on its way out then, too late to take the editor out of
// it: what the editor subscribed to on Home Assistant's page ends here, or
// the providers would keep feeding an editor nobody sees.
const dropped = () => {
  gone = true;
  unbridge();
};
window.addEventListener("pagehide", dropped);

// Out of the page, the editor ends its subscriptions itself.
onBeforeUnmount(() => {
  window.removeEventListener("pagehide", dropped);
  gone = true;
  editor.value?.remove();
  unbridge();
});

const reset = () => {
  if (editor.value) {
    editor.value.value = sample();
  }
};
</script>

<template>
  <!-- A row of the code editor's card, the editor across its full width. -->
  <div
    v-show="editor"
    class="border-t border-muted px-4 py-3.5 sm:px-5"
    data-code-editor-preview
  >
    <div class="mb-3 flex gap-6">
      <div class="min-w-0 flex-1">
        <h3 class="mb-0.5 text-sm font-medium text-highlighted">
          {{ t("settings_page.code_editor.preview.name") }}
        </h3>
        <p class="text-[13px]/snug text-muted">
          {{ t("settings_page.code_editor.preview.description") }}
        </p>
      </div>
      <UButton
        icon="i-mdi-restore"
        size="sm"
        color="neutral"
        variant="outline"
        class="shrink-0 self-start"
        data-code-editor-preview-reset
        @click="reset"
      >
        {{ t("settings_page.code_editor.preview.reset") }}
      </UButton>
    </div>
    <!-- Code reads left to right in every language. -->
    <div
      ref="holder"
      dir="ltr"
      class="overflow-hidden rounded-md border border-muted"
      :style="variables"
    />
  </div>
</template>
