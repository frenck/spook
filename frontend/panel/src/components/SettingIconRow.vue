<script lang="ts">
// Counts every change of the icon, an upload or a clear, on every visit to
// the page. Only the newest may set it: one from an earlier visit that is
// late must not undo it.
let newestChange = 0;
</script>

<script setup lang="ts">
/**
 * The icon of the browser tab: what it is, a look at it, and a field to
 * drop or select another image in.
 *
 * Uploaded through Spook, into Home Assistant's own image upload, the one
 * the picture of a person goes through, and set right after. Spook writes
 * down what it uploaded: only those it takes as an icon. Checked before it
 * goes: the type and the size Home Assistant takes, and a square big enough
 * for every size an icon is shown in. Spook deletes the image it replaces,
 * and the one it clears. One uploaded that Spook then refuses, this row
 * deletes again. Setting one while Spook reloads goes again in a moment.
 * An upload Spook refuses while it reloads does not: picked again, it goes.
 * Left, the row lets what is on its way go on, and sends one that waits
 * right away, once.
 */
import {
  deleteImage,
  IMAGE_LARGEST,
  IMAGE_TYPES,
  imageUrl,
  uploadImage,
  UploadRefused,
} from "@spook/shared/image-upload";
import type { SpookSettings } from "@spook/shared/websocket/settings-subscribe";
import {
  BROWSER_TAB_ICON_NAME,
  BROWSER_TAB_ICON_SMALLEST,
  BROWSER_TAB_ICON_UPLOAD,
} from "@spook/shared/websocket/settings-update";
import { onScopeDispose, ref, useTemplateRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { inLine } from "../composables/settings";
import { useStrings } from "../composables/strings";

const props = defineProps<{
  /** The ID of the image Spook holds now, `null` while it is not set. */
  saved: string | null;
  name: string;
  description: string;
  /** Changes settings, and resolves once Home Assistant answered. */
  update: (changes: Partial<SpookSettings>) => Promise<void>;
}>();

const t = useStrings();
const toast = useToast();
const hass = useHass();

// The file just dropped or selected. Emptied again right away: the look at
// the icon is what shows what is set.
const picked = ref<File | null>(null);

// The field itself, for the file input in it.
const field = useTemplateRef<{ inputRef?: HTMLInputElement }>("field");

// An upload, or a save, is on its way.
const busy = ref(false);

const ACCEPT = IMAGE_TYPES.join(",");

const refuse = (reason: string, description?: string) => {
  toast.add({
    color: "error",
    icon: "i-mdi-alert-circle-outline",
    title: t(`settings_page.browser_tab.icon.${reason}`),
    description,
  });
};

const messageOf = (error: unknown): string | undefined =>
  (error as { message?: string } | undefined)?.message;

/** Returns why the image will not do as an icon, or nothing if it does. */
const problemWith = async (file: File): Promise<string | undefined> => {
  if (!IMAGE_TYPES.includes(file.type)) {
    return "wrong_type";
  }

  if (file.size > IMAGE_LARGEST) {
    return "too_large";
  }

  let width: number;
  let height: number;
  try {
    const bitmap = await createImageBitmap(file);
    ({ width, height } = bitmap);
    bitmap.close();
  } catch {
    return "unreadable";
  }

  if (width !== height || width < BROWSER_TAB_ICON_SMALLEST) {
    return "wrong_shape";
  }

  return undefined;
};

// The page went: a change refused while Spook reloads is not asked again.
let gone = false;

/** Whether a change is still the one to make: the newest of any visit. */
const isNewest = (change: number): boolean => change === newestChange;

// A change asked while Spook was not loaded, sent again in a moment.
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retry: (() => Promise<void>) | undefined;

// A spinner while a retry waits: the icon is not set yet.
const waiting = ref(false);

const stopRetry = () => {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  retry = undefined;
  waiting.value = false;
};

const retryLater = (change: number, again: () => Promise<void>) => {
  if (gone || !isNewest(change)) {
    return;
  }

  stopRetry();
  waiting.value = true;
  retry = again;
  retryTimer = setTimeout(() => {
    stopRetry();
    void again();
  }, RETRY_AFTER);
};

const codeOf = (error: unknown): unknown =>
  (error as { code?: unknown } | null)?.code;

// Home Assistant answered, and said no. A connection lost on the way is no
// answer: the change may be saved, only its reply lost.
const isAnswer = (error: unknown): boolean => typeof codeOf(error) === "string";

const sendIcon = async (file: File, change: number, again = false) => {
  // Spook started between the upload and setting it, and deleted it with the
  // other uploads that were not set. Uploaded again, it is there: once.
  let uploadAgain = false;

  busy.value = true;
  try {
    const problem = await problemWith(file);
    if (!isNewest(change)) {
      return;
    }

    if (problem) {
      refuse(problem);
      return;
    }

    let imageId: string;
    try {
      ({ id: imageId } = await uploadImage(
        hass.value,
        file,
        BROWSER_TAB_ICON_NAME,
        BROWSER_TAB_ICON_UPLOAD,
      ));
    } catch (error) {
      if (!isNewest(change)) {
        return;
      }

      // Spook reloads, and takes uploads again in a moment. Not tried
      // again by itself: the image goes once somebody picks it again.
      if (error instanceof UploadRefused && error.status === 503) {
        refuse("restarting");
      } else {
        refuse("upload_failed", messageOf(error));
      }
      return;
    }

    await inLine(async () => {
      // A newer change while this one uploaded, maybe on a later visit.
      // Not set, so nobody needs it.
      if (!isNewest(change)) {
        void deleteImage(hass.value, imageId).catch(() => undefined);
        return;
      }

      try {
        await props.update({ browser_tab_icon: imageId });
      } catch (error) {
        // Maybe set after all. If not, Spook deletes it at its next start.
        if (!isAnswer(error)) {
          refuse("refused", messageOf(error));
          return;
        }

        // Not set, so nobody sees it. Spook would tidy it away at its next
        // start, but there is no reason to wait for that.
        void deleteImage(hass.value, imageId).catch(() => undefined);

        // Spook reloads, or Home Assistant starts: asked too early. Its start
        // deletes an upload that is not set, so the whole upload goes again.
        if (problemOf(error) === "not_loaded") {
          retryLater(change, () => sendIcon(file, change));
          return;
        }

        if (codeOf(error) === "not_found" && !again) {
          uploadAgain = true;
          return;
        }

        refuse("refused", messageOf(error));
      }
    });
  } finally {
    busy.value = false;
  }

  // Out of line: the next change waits for this one.
  if (uploadAgain) {
    await sendIcon(file, change, true);
  }
};

const upload = async (file: File | null | undefined) => {
  picked.value = null;
  // The input keeps the file it had, and the same file selected again is
  // no change to it: nothing would happen after a refusal, or a clear.
  if (field.value?.inputRef) {
    field.value.inputRef.value = "";
  }

  if (!file || busy.value) {
    return;
  }

  stopRetry();
  await sendIcon(file, ++newestChange);
};

const sendClear = async (change: number) => {
  busy.value = true;
  try {
    await inLine(async () => {
      if (!isNewest(change)) {
        return;
      }

      try {
        await props.update({ browser_tab_icon: null });
      } catch (error) {
        if (problemOf(error) === "not_loaded") {
          retryLater(change, () => sendClear(change));
          return;
        }

        refuse("refused", messageOf(error));
      }
    });
  } finally {
    busy.value = false;
  }
};

const clear = async () => {
  stopRetry();
  await sendClear(++newestChange);
};

// Left while a change waits for Spook: it is still meant, so it goes now,
// once. One that lands after a change of a later visit sets nothing.
onScopeDispose(() => {
  gone = true;
  const waitingChange = retry;
  stopRetry();
  void waitingChange?.();
});
</script>

<template>
  <div
    class="flex flex-col gap-3 border-b border-muted px-4 py-3.5 last:border-b-0 sm:flex-row sm:items-start sm:gap-6 sm:px-5"
    data-setting="browser_tab_icon"
  >
    <div class="min-w-0 flex-1">
      <span class="mb-0.5 block text-sm font-medium text-highlighted">
        {{ name }}
      </span>
      <p class="text-[13px]/snug text-muted">{{ description }}</p>
    </div>

    <div class="flex shrink-0 items-center gap-2">
      <!-- The icon as a tab shows it, served the way the tab gets it. -->
      <div
        class="flex size-10 shrink-0 items-center justify-center rounded-md border border-muted bg-elevated"
      >
        <img
          v-if="saved"
          :src="imageUrl(saved, 256)"
          alt=""
          class="size-8 object-contain"
          data-icon-preview
        />
        <UIcon
          v-else
          name="i-mdi-image-outline"
          class="size-5 text-dimmed"
          data-no-icon
        />
      </div>

      <UFileUpload
        ref="field"
        :model-value="picked"
        :accept="ACCEPT"
        :preview="false"
        :disabled="busy"
        :label="t('settings_page.browser_tab.icon.upload')"
        :description="t('settings_page.browser_tab.icon.types')"
        icon="i-mdi-image-plus-outline"
        layout="list"
        size="sm"
        class="w-44"
        :ui="{ base: 'min-h-0 px-3 py-2', avatar: 'hidden' }"
        data-icon-upload
        @update:model-value="upload"
        @reject="refuse('wrong_type')"
      />

      <UButton
        v-if="saved"
        icon="i-mdi-close"
        color="neutral"
        variant="ghost"
        size="sm"
        :disabled="busy"
        :aria-label="t('settings_page.browser_tab.icon.clear')"
        data-icon-clear
        @click="clear"
      />
      <UIcon
        name="i-mdi-loading"
        class="size-4 animate-spin text-dimmed"
        :class="{ invisible: !busy && !waiting }"
        data-saving
      />
    </div>
  </div>
</template>
