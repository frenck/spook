<script setup lang="ts">
/**
 * What can change about one of your `my:` icons, on its detail: its
 * keywords, its name, and whether it is there at all.
 *
 * Every change goes into the SVG file itself. A rename keeps the old name
 * in the file, so whatever uses it keeps drawing the icon. Deleting
 * removes the file, after a question. Both show where it is used first,
 * and change none of those places. An old name nothing uses can go, after
 * a question too: Spook checks the home again before it does.
 */
import type { IconUsage } from "@spook/shared/websocket/icons-usages";
import { deleteLocalIcon } from "@spook/shared/websocket/local-icons-delete";
import {
  localIconRefusalOf,
  updateLocalIcon,
  type LocalIconChange,
} from "@spook/shared/websocket/local-icons-update";
import { computed, ref, watch } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import {
  isIconName,
  LOCAL_PREFIX,
  tidyIconName,
  tidyKeyword,
  type BrowsedIcon,
} from "../icon-browser";
import { usagesOfOldName } from "../icon-usages";
import IconUsageList from "./IconUsageList.vue";

const props = defineProps<{
  icon: BrowsedIcon;
  /** Where the files are, like `spook/icons`. */
  folder: string;
  /** Where it is used, by its name or an old one. Unknown while undefined. */
  usages?: IconUsage[];
  /** Whether the usages may miss some, like on a dashboard not read. */
  usagesUnsure?: boolean;
}>();
const emit = defineEmits<{
  /** Its keywords changed. */
  changed: [];
  /** It has this name now, without `my:`. */
  renamed: [name: string];
  deleted: [];
}>();

const t = useStrings();
const hass = useHass();
const toast = useToast();

const busy = ref(false);

/** Says why a change was not made, in the user's language where it can. */
const refused = (error: unknown) => {
  const refusal = localIconRefusalOf(error);
  toast.add({
    color: "error",
    icon: "i-mdi-alert-circle-outline",
    title: t("icons_page.mine.refused"),
    description: refusal
      ? t(`icons_page.mine.refusals.${refusal}`)
      : (error as { message?: string } | undefined)?.message,
  });
};

const change = async (fields: LocalIconChange): Promise<boolean> => {
  busy.value = true;
  try {
    await updateLocalIcon(hass.value, props.icon.name, fields);
    return true;
  } catch (error) {
    refused(error);
    return false;
  } finally {
    busy.value = false;
  }
};

// Keywords: a draft until saved, started again for every icon opened.
const keywords = ref<string[]>([]);
watch(
  () => props.icon.keywords,
  (saved) => {
    keywords.value = [...saved];
  },
  { immediate: true },
);
const keywordsChanged = computed(
  () => keywords.value.join(",") !== props.icon.keywords.join(","),
);

const saveKeywords = async () => {
  if (await change({ keywords: keywords.value })) {
    toast.add({
      color: "success",
      icon: "i-mdi-check",
      title: t("icons_page.mine.keywords_saved"),
    });
    emit("changed");
  }
};

// Rename: a field that opens on demand, with the name it is going to be.
const renaming = ref(false);
const typedName = ref("");
const newName = computed(() => tidyIconName(typedName.value));
const canRename = computed(
  () => isIconName(newName.value) && newName.value !== props.icon.name,
);

const startRename = () => {
  typedName.value = props.icon.name;
  renaming.value = true;
};
watch(
  () => props.icon.icon,
  () => {
    renaming.value = false;
  },
);

const rename = async () => {
  if (!canRename.value) {
    return;
  }

  const before = props.icon.icon;
  const name = newName.value;
  if (await change({ new_name: name })) {
    renaming.value = false;
    toast.add({
      color: "success",
      icon: "i-mdi-check",
      title: t("icons_page.mine.renamed", {
        icon: `${LOCAL_PREFIX}:${name}`,
        old: before,
      }),
    });
    emit("renamed", name);
  }
};

// Old names: each one nothing uses can go. Only offered when the usages
// are known and complete; Spook checks again itself before it removes.
const oldNames = computed(() =>
  (props.icon.aliases ?? []).map((alias) => {
    const icon = `${LOCAL_PREFIX}:${alias}`;
    return {
      alias,
      icon,
      used: props.usages ? usagesOfOldName(props.usages, icon).length : 0,
    };
  }),
);
const canRemoveOldNames = computed(
  () => props.usages !== undefined && !props.usagesUnsure,
);

// Kept after the question closes, so its title does not change on the way out.
const removingOldName = ref("");
const removeOldNameOpen = ref(false);

const askRemoveOldName = (alias: string) => {
  removingOldName.value = alias;
  removeOldNameOpen.value = true;
};

const removeOldName = async () => {
  removeOldNameOpen.value = false;
  const alias = removingOldName.value;
  if (await change({ remove_aliases: [alias] })) {
    toast.add({
      color: "success",
      icon: "i-mdi-check",
      title: t("icons_page.mine.old_name_removed", {
        icon: `${LOCAL_PREFIX}:${alias}`,
      }),
    });
    emit("changed");
  }
};

// Delete: only after a question that says what happens.
const confirmOpen = ref(false);
const remove = async () => {
  confirmOpen.value = false;
  busy.value = true;
  try {
    await deleteLocalIcon(hass.value, props.icon.name);
  } catch (error) {
    refused(error);
    return;
  } finally {
    busy.value = false;
  }

  toast.add({
    color: "success",
    icon: "i-mdi-check",
    title: t("icons_page.mine.deleted", { icon: props.icon.icon }),
  });
  emit("deleted");
};
</script>

<template>
  <div class="flex flex-col gap-5" data-local-icon-editor>
    <section>
      <label
        for="local-icon-keywords"
        class="mb-2 block text-sm font-semibold text-highlighted"
      >
        {{ t("icons_page.detail.keywords") }}
      </label>
      <UInputTags
        id="local-icon-keywords"
        v-model="keywords"
        :placeholder="t('icons_page.mine.keywords_placeholder')"
        :convert-value="tidyKeyword"
        delimiter=","
        add-on-paste
        add-on-blur
        :disabled="busy"
        class="w-full"
        data-keywords-input
      />
      <p class="mt-1.5 text-[13px]/snug text-muted">
        {{ t("icons_page.mine.keywords_help") }}
      </p>
      <UButton
        v-if="keywordsChanged"
        class="mt-2"
        icon="i-mdi-content-save-outline"
        :label="t('icons_page.mine.save')"
        :loading="busy"
        data-save-keywords
        @click="saveKeywords"
      />
    </section>

    <section v-if="icon.aliases?.length" data-aliases>
      <h3 class="mb-2 text-sm font-semibold text-highlighted">
        {{ t("icons_page.mine.old_names") }}
      </h3>
      <ul class="flex flex-wrap gap-1.5">
        <li
          v-for="oldName in oldNames"
          :key="oldName.alias"
          class="flex items-center gap-1"
          :data-old-name="oldName.alias"
        >
          <UBadge
            color="neutral"
            variant="outline"
            size="md"
            class="font-mono"
            :label="oldName.icon"
          />
          <span
            v-if="oldName.used"
            class="text-[13px] text-muted"
            data-old-name-used
          >
            {{ t("icons_page.mine.old_name_used", { count: oldName.used }) }}
          </span>
          <UButton
            v-else-if="canRemoveOldNames"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-mdi-close"
            :aria-label="
              t('icons_page.mine.old_name_remove', { icon: oldName.icon })
            "
            :disabled="busy"
            data-old-name-remove
            @click="askRemoveOldName(oldName.alias)"
          />
        </li>
      </ul>
      <p class="mt-1.5 text-[13px]/snug text-muted">
        {{ t("icons_page.mine.old_names_help") }}
      </p>
      <p
        v-if="usagesUnsure"
        class="mt-1.5 text-[13px]/snug text-muted"
        data-old-names-unsure
      >
        {{ t("icons_page.mine.old_names_unsure") }}
      </p>
    </section>

    <section v-if="renaming" data-rename>
      <label
        for="local-icon-name"
        class="mb-2 block text-sm font-semibold text-highlighted"
      >
        {{ t("icons_page.mine.new_name") }}
      </label>
      <form class="flex flex-col gap-2" @submit.prevent="rename">
        <UInput
          id="local-icon-name"
          v-model="typedName"
          autocomplete="off"
          spellcheck="false"
          autofocus
          :disabled="busy"
          class="w-full font-mono"
          :ui="{ leading: 'pointer-events-none' }"
          data-name-input
        >
          <template #leading>
            <span class="font-mono text-sm text-dimmed"
              >{{ LOCAL_PREFIX }}:</span
            >
          </template>
        </UInput>
        <p class="text-[13px]/snug text-muted">
          <template v-if="newName && newName !== typedName.trim()">
            {{
              t("icons_page.mine.becomes", {
                icon: `${LOCAL_PREFIX}:${newName}`,
              })
            }}
          </template>
          {{ t("icons_page.mine.rename_help") }}
        </p>
        <template v-if="usages?.length">
          <p class="text-[13px]/snug text-muted" data-rename-usages>
            {{
              t("icons_page.mine.rename_usages", {
                count: usages.length,
                icon: icon.icon,
              })
            }}
          </p>
          <IconUsageList :usages="usages" />
        </template>
        <div class="flex gap-2">
          <UButton
            type="submit"
            :label="t('icons_page.mine.rename')"
            :disabled="!canRename"
            :loading="busy"
            data-save-name
          />
          <UButton
            color="neutral"
            variant="ghost"
            :label="t('icons_page.mine.cancel')"
            @click="renaming = false"
          />
        </div>
      </form>
    </section>

    <div v-else class="flex flex-wrap gap-2">
      <UButton
        color="neutral"
        variant="outline"
        icon="i-mdi-pencil-outline"
        :label="t('icons_page.mine.rename')"
        :disabled="busy"
        data-rename-start
        @click="startRename"
      />
      <UButton
        color="error"
        variant="outline"
        icon="i-mdi-delete-outline"
        :label="t('icons_page.mine.delete')"
        :disabled="busy"
        data-delete
        @click="confirmOpen = true"
      />
    </div>

    <!-- Over the detail it opens from, which sits over the panel's bar. -->
    <UModal
      v-model:open="removeOldNameOpen"
      :ui="{ overlay: 'z-30', content: 'z-30' }"
      :title="
        t('icons_page.mine.old_name_remove_title', {
          icon: `${LOCAL_PREFIX}:${removingOldName}`,
        })
      "
      :description="
        t('icons_page.mine.old_name_remove_text', {
          icon: `${LOCAL_PREFIX}:${removingOldName}`,
        })
      "
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            data-cancel
            @click="removeOldNameOpen = false"
          >
            {{ t("icons_page.mine.cancel") }}
          </UButton>
          <UButton color="error" data-go-remove-old-name @click="removeOldName">
            {{ t("icons_page.mine.remove") }}
          </UButton>
        </div>
      </template>
    </UModal>

    <UModal
      v-model:open="confirmOpen"
      :ui="{ overlay: 'z-30', content: 'z-30' }"
      :title="t('icons_page.mine.delete_title', { icon: icon.icon })"
      :description="
        t('icons_page.mine.delete_text', { folder, icon: icon.icon })
      "
    >
      <template v-if="icon.aliases?.length || usages" #body>
        <div class="flex flex-col gap-3">
          <template v-if="usages?.length">
            <p class="text-sm text-muted" data-delete-usages>
              {{ t("icons_page.mine.delete_usages", { count: usages.length }) }}
            </p>
            <IconUsageList :usages="usages" />
          </template>
          <p v-else-if="usages" class="text-sm text-muted" data-delete-unused>
            {{ t("icons_page.usages.none") }}
          </p>
          <p v-if="icon.aliases?.length" class="text-sm text-muted">
            {{ t("icons_page.mine.delete_old_names") }}
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            data-cancel
            @click="confirmOpen = false"
          >
            {{ t("icons_page.mine.cancel") }}
          </UButton>
          <UButton color="error" data-go @click="remove">
            {{ t("icons_page.mine.delete") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
