<script setup lang="ts">
/**
 * Your own icons, added on the Icons tab: SVG files dropped here, anywhere
 * on the tab, or picked. Each one gets a card of its own, to look at, name
 * and save. See `IconUploadCard.vue`.
 *
 * The clean up of a file in `spook/icons/` that Spook cannot use is a card
 * here too, opened from the list of those files or from its repair, by
 * `?clean=<file>` in the address.
 */
import type { IconSource } from "@spook/shared/websocket/local-icons-clean";
import { UPLOAD_LARGEST } from "@spook/shared/websocket/local-icons-clean";
import { computed, ref, shallowRef, useTemplateRef } from "vue";
import { useStrings } from "../composables/strings";
import { pickFiles, UPLOAD_MOST, type SkippedFile } from "../icon-uploads";
import IconUploadCard from "./IconUploadCard.vue";
import PanelCard from "./PanelCard.vue";

const props = defineProps<{
  existing: { icons: readonly string[]; files: readonly string[] };
  folder: string;
  /** The file in the folder to clean up, from the address. */
  cleanFile?: string;
}>();
const emit = defineEmits<{
  /** An icon was saved: the folder changed. */
  saved: [icon: string];
  /** The clean up of the file in the address is done, or put away. */
  cleaned: [];
}>();

const t = useStrings();

interface Upload {
  key: number;
  fileName: string;
  source: IconSource;
}

let nextKey = 0;
const uploads = shallowRef<Upload[]>([]);
const skipped = shallowRef<SkippedFile[]>([]);
const tooMany = ref(false);
const over = ref(false);
const picker = useTemplateRef<HTMLInputElement>("picker");

/** Adds dropped or picked files, each as a card. */
const add = async (files: readonly File[]) => {
  const picked = pickFiles(files);
  skipped.value = picked.skipped;
  tooMany.value = picked.tooMany;
  const read = await Promise.all(
    picked.files.map(async (file) => ({
      key: nextKey++,
      fileName: file.name,
      source: { content: await file.text(), file_name: file.name },
    })),
  );
  uploads.value = [...read, ...uploads.value];
};

const onPicked = (event: Event) => {
  const input = event.target as HTMLInputElement;
  void add([...(input.files ?? [])]);
  // The same file picked again is a change too.
  input.value = "";
};

const onDrop = (event: DragEvent) => {
  over.value = false;
  void add([...(event.dataTransfer?.files ?? [])]);
};

const removeUpload = (key: number) => {
  uploads.value = uploads.value.filter((upload) => upload.key !== key);
};

const onSaved = (key: number, icon: string) => {
  removeUpload(key);
  emit("saved", icon);
};

// The clean up from the address: one card, for as long as it is there.
const cleanUp = computed<Upload | undefined>(() =>
  props.cleanFile
    ? {
        key: -1,
        fileName: props.cleanFile,
        source: { file: props.cleanFile },
      }
    : undefined,
);
const cleanUpGone = computed(
  () =>
    props.cleanFile !== undefined &&
    !props.existing.files.includes(props.cleanFile),
);

defineExpose({ add, over });
</script>

<template>
  <PanelCard
    :title="t('icons_page.upload.title')"
    icon="i-mdi-tray-arrow-up"
    data-uploads
  >
    <div class="px-4 py-3.5 sm:px-5">
      <div
        class="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors"
        :class="
          over ? 'border-primary bg-primary/5' : 'border-default bg-muted/40'
        "
        data-drop
        @dragenter.prevent="over = true"
        @dragover.prevent="over = true"
        @dragleave="over = false"
        @drop.prevent.stop="onDrop"
      >
        <UIcon
          name="i-mdi-tray-arrow-up"
          class="size-8 text-dimmed"
          aria-hidden="true"
        />
        <p class="max-w-prose text-sm text-muted">
          {{ t("icons_page.upload.intro") }}
        </p>
        <UButton
          color="neutral"
          variant="outline"
          icon="i-mdi-file-plus-outline"
          data-pick
          @click="picker?.click()"
        >
          {{ t("icons_page.upload.pick") }}
        </UButton>
        <input
          ref="picker"
          type="file"
          accept=".svg,image/svg+xml"
          multiple
          class="hidden"
          data-file-input
          @change="onPicked"
        />
        <p class="text-xs text-dimmed">
          {{
            t("icons_page.upload.limits", {
              size: String(UPLOAD_LARGEST / 1024),
              count: String(UPLOAD_MOST),
            })
          }}
        </p>
      </div>

      <ul
        v-if="skipped.length || tooMany"
        class="mt-3 flex flex-col gap-1 text-[13px] text-warning"
        data-skipped
      >
        <li v-if="tooMany">
          {{
            t("icons_page.upload.too_many_files", {
              count: String(UPLOAD_MOST),
            })
          }}
        </li>
        <li
          v-for="file in skipped"
          :key="file.file"
          :data-skipped-file="file.file"
        >
          {{
            file.reason === "not_svg"
              ? t("icons_page.upload.not_svg_file", { file: file.file })
              : t("icons_page.upload.too_big_file", {
                  file: file.file,
                  size: String(file.size),
                  limit: String(UPLOAD_LARGEST / 1024),
                })
          }}
        </li>
      </ul>
    </div>

    <div v-if="cleanFile" class="border-t border-muted">
      <p
        v-if="cleanUpGone"
        class="px-4 py-3 text-[13px] text-muted sm:px-5"
        data-clean-up-gone
      >
        {{ t("icons_page.upload.clean_up_gone", { file: cleanFile }) }}
      </p>
      <IconUploadCard
        v-else-if="cleanUp"
        :key="cleanFile"
        :source="cleanUp.source"
        :file-name="cleanUp.fileName"
        :existing="existing"
        :folder="folder"
        @saved="(icon) => (emit('saved', icon), emit('cleaned'))"
        @remove="emit('cleaned')"
      />
    </div>

    <div v-if="uploads.length" class="border-t border-muted">
      <IconUploadCard
        v-for="upload in uploads"
        :key="upload.key"
        :source="upload.source"
        :file-name="upload.fileName"
        :existing="existing"
        :folder="folder"
        @saved="(icon) => onSaved(upload.key, icon)"
        @remove="removeUpload(upload.key)"
      />
    </div>
  </PanelCard>
</template>
