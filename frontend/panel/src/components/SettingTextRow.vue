<script setup lang="ts">
/**
 * One of Spook's own settings that is text: what it is, and its field.
 *
 * Saved once the field takes it, on Enter or when it loses focus (the
 * browser's `change`), never while it is typed. Empty unsets it. Every save
 * of the page waits its turn, like the numbers do, and what comes back never overwrites an edit
 * that is newer. Spook refusing it says why, in Spook's words. Too long
 * too: the field has no limit of its own, a browser counts an emoji as two
 * characters where Spook counts one.
 */
import type {
  SpookSettings,
  SpookTextSetting,
} from "@spook/shared/websocket/settings-subscribe";
import { computed, onScopeDispose, ref, watch } from "vue";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { tidyText } from "@spook/shared/websocket/settings-update";
import { inLine, lastKnown } from "../composables/settings";
import { useStrings } from "../composables/strings";

const props = defineProps<{
  setting: SpookTextSetting;
  /** What Spook holds now, `null` while it is not set. */
  saved: string | null;
  name: string;
  description: string;
  /** What the field shows while empty: what goes when nothing is set. */
  placeholder: string;
  /** Changes settings, and resolves once Home Assistant answered. */
  update: (changes: Partial<SpookSettings>) => Promise<void>;
  /** What Spook holds, and how many events told it, read right now. */
  heard: () => { settings: SpookSettings | undefined; events: number };
}>();

const t = useStrings();
const toast = useToast();

const id = computed(() => `spook-setting-${props.setting}`);

// A save of this field is on its way.
const saving = ref(false);

// What the field shows. Follows Spook, unless an edit is not saved yet.
const draft = ref("");

// Counts every edit of the field, and notes the newest one that is saved,
// or given up on. In between, the field holds what somebody typed.
let edits = 0;
let settled = 0;

// The page went: a save that is asked too early is not asked again.
let gone = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

// What Spook holds, as far as this row knows. Its own, not `saved`: once
// the page is gone, that is not told anything any more.
let held = props.saved;

watch(
  () => props.saved,
  (saved) => {
    held = saved;
    if (settled === edits) {
      draft.value = saved ?? "";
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

  // Tidied the way Spook tidies: spaces around it go, and empty is unset.
  // Not more: what Spook refuses has to reach Spook, never clear the title.
  const wanted = tidyText(draft.value) || null;
  // Compared with the newest word of any page, where unset is a word too.
  const known = lastKnown(props.setting);
  const current = known === undefined ? held : known;
  if (wanted !== current) {
    saving.value = true;
    try {
      await props.update({ [props.setting]: wanted });
      // As Spook saved it, which tidies a little more than the browser
      // does. From the answer, unless an event came in meanwhile: then
      // from that, which is newer.
      held = props.heard().settings?.[props.setting] ?? null;
    } catch (error) {
      // Spook reloads, or Home Assistant starts: asked too early. The edit
      // stays, and is saved again in a moment.
      if (problemOf(error) === "not_loaded") {
        if (!gone && edit === edits) {
          clearTimeout(retryTimer);
          retryTimer = setTimeout(() => void save(), RETRY_AFTER);
        }
        return;
      }

      toast.add({
        color: "error",
        icon: "i-mdi-alert-circle-outline",
        title: t("settings_page.own.refused"),
        description: (error as { message?: string } | undefined)?.message,
      });

      // Back to what Spook holds, by the newest word of any page: an
      // earlier visit can have saved one this row never heard of.
      const newest = lastKnown(props.setting);
      if (newest !== undefined) {
        held = newest;
      }
    } finally {
      saving.value = false;
    }
  } else {
    // Spook holds it already, maybe by a save this row never heard of.
    held = wanted;
  }

  settled = Math.max(settled, edit);
  if (edit === edits) {
    draft.value = held ?? "";
  }
};

const save = (): Promise<void> => {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  const edit = edits;
  return inLine(() => saveEdit(edit));
};

// A retry saves the edit the field took. Typing again makes a newer one,
// which is not taken yet: that one saves on its own Enter or blur.
const typed = (value: string | number) => {
  edits++;
  draft.value = String(value);
  clearTimeout(retryTimer);
  retryTimer = undefined;
};

// Enter takes the title, without leaving the field. Not while a word is
// still composed, in Japanese for one: there Enter picks the characters.
// A browser that sends `change` on Enter too saves once: the second finds
// Spook holds it already.
const entered = (event: KeyboardEvent) => {
  if (event.isComposing) {
    return;
  }
  void save();
};

// Left before the field took it: what was typed is still meant.
onScopeDispose(() => {
  gone = true;
  clearTimeout(retryTimer);
  if (settled !== edits) {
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
      <UInput
        :id="id"
        :model-value="draft"
        :placeholder="placeholder"
        size="sm"
        class="w-56"
        autocomplete="off"
        spellcheck="false"
        @update:model-value="typed"
        @change="save"
        @keydown.enter="entered"
      />
      <UIcon
        name="i-mdi-loading"
        class="size-4 animate-spin text-dimmed"
        :class="{ invisible: !saving }"
        data-saving
      />
    </div>
  </div>
</template>
