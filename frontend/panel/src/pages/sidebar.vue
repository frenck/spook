<script setup lang="ts">
/**
 * Sidebar: Spook's own items in it to switch on and off, Home Assistant's
 * sidebar items to rename, give another icon, hide or keep for
 * administrators, and Spook's shortcuts to any page inside Home Assistant.
 *
 * All of it is for everybody. Each user can still hide and move items for
 * themselves under Edit sidebar in Home Assistant.
 */
import type { SpookSidebarShortcutFields } from "@spook/shared/websocket/sidebar-shortcuts-create";
import type {
  SpookSidebarPathProblem,
  SpookSidebarShortcut,
} from "@spook/shared/websocket/sidebar-shortcuts-list";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import PanelCard from "../components/PanelCard.vue";
import SidebarItemDialog from "../components/SidebarItemDialog.vue";
import SidebarOwnItems from "../components/SidebarOwnItems.vue";
import SidebarRow from "../components/SidebarRow.vue";
import SidebarShortcutDialog from "../components/SidebarShortcutDialog.vue";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { useSidebar, type SidebarItemChanges } from "../composables/sidebar";
import { useStrings } from "../composables/strings";
import type { SidebarItem } from "../sidebar";

const PATH_PROBLEMS: readonly string[] = [
  "invalid",
  "one_part",
  "unknown_page",
  "taken",
] satisfies SpookSidebarPathProblem[];

const t = useStrings();
const toast = useToast();
const {
  items,
  shortcuts,
  loaded,
  problem,
  createShortcut,
  updateShortcut,
  deleteShortcut,
  updateItem,
} = useSidebar();

const busy = ref(false);

const refused = (error: unknown) => {
  toast.add({
    color: "error",
    icon: "i-mdi-alert-circle-outline",
    title: t("sidebar_page.refused"),
    description: (error as { message?: string } | undefined)?.message,
  });
};

// The sidebar item being edited. Kept by its path, so a change Home
// Assistant sends meanwhile shows in the dialog's title.
const editingPath = ref<string>();
const editing = computed<SidebarItem | undefined>(() =>
  items.value.find((item) => item.urlPath === editingPath.value),
);
const itemOpen = computed({
  get: () => editing.value !== undefined,
  set: (open: boolean) => {
    if (!open) {
      editingPath.value = undefined;
    }
  },
});

// The shortcut being added or changed: null while adding one.
const shortcutEditing = ref<SpookSidebarShortcut | null>();

// Counts up whenever a dialog opens or closes. An answer for a dialog that
// was closed meanwhile leaves the next one alone, also one for the same
// item, and a save waiting to be sent again is not sent.
let session = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
// A shortcut save or remove waits to be sent again. The dialog stays busy
// meanwhile, so nothing typed in it is lost to the older values.
const waiting = ref(false);
watch(
  [editingPath, shortcutEditing],
  () => {
    session++;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    waiting.value = false;
  },
  // At once, not before the next render: an answer must not slip in
  // between closing a dialog and counting it closed.
  { flush: "sync" },
);
// A page that goes ends its session too, so a request still under way
// cannot ask for a retry once nobody looks.
onBeforeUnmount(() => {
  session++;
  clearTimeout(retryTimer);
});

/**
 * Spook reloads, or Home Assistant starts: not refused, only asked too
 * early. The dialog stays as it is, and the same is sent again in a moment.
 */
const sendAgainLater = (again: () => Promise<void>) => {
  clearTimeout(retryTimer);
  waiting.value = true;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void again().finally(() => {
      // Unless that one waits again.
      waiting.value = retryTimer !== undefined;
    });
  }, RETRY_AFTER);
};

const saveItem = async (changes: SidebarItemChanges) => {
  const item = editing.value;
  if (!item) {
    return;
  }
  if (Object.keys(changes).length === 0) {
    itemOpen.value = false;
    return;
  }

  const started = session;
  busy.value = true;
  try {
    await updateItem(item.urlPath, changes);
    if (started === session) {
      itemOpen.value = false;
    }
  } catch (error) {
    refused(error);
  } finally {
    busy.value = false;
  }
};

const shortcutOpen = computed({
  get: () => shortcutEditing.value !== undefined,
  set: (open: boolean) => {
    if (!open) {
      shortcutEditing.value = undefined;
      refusal.value = undefined;
    }
  },
});
const refusal = ref<{ path: string; problem: SpookSidebarPathProblem }>();

const codeOf = (error: unknown): string | undefined =>
  (error as { code?: string } | undefined)?.code;

/**
 * What the dialog changed of the shortcut it opened with. The rest is left
 * out, so it stays the way it is now: another administrator may have made
 * the shortcut admin only meanwhile, and sending the old value back would
 * open it to everybody again.
 */
const changedFields = (
  opened: SpookSidebarShortcut,
  fields: SpookSidebarShortcutFields,
): Partial<SpookSidebarShortcutFields> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        opened[key as keyof SpookSidebarShortcutFields] !== value,
    ),
  );

const saveShortcut = async (fields: SpookSidebarShortcutFields) => {
  const current = shortcutEditing.value;
  const changes = current ? changedFields(current, fields) : fields;
  if (current && Object.keys(changes).length === 0) {
    shortcutOpen.value = false;
    return;
  }

  const started = session;
  clearTimeout(retryTimer);
  busy.value = true;
  try {
    if (current) {
      await updateShortcut(current.shortcut_id, changes);
    } else {
      await createShortcut(fields);
    }
    if (started === session) {
      shortcutOpen.value = false;
    }
  } catch (error) {
    // A dialog closed meanwhile has no field to put a reason under, and
    // nothing to send again: the toast says it was not taken.
    const open = started === session;
    if (open && problemOf(error) === "not_loaded") {
      sendAgainLater(() => saveShortcut(fields));
      return;
    }
    const code = codeOf(error);
    if (open && code && PATH_PROBLEMS.includes(code)) {
      refusal.value = {
        path: fields.path,
        problem: code as SpookSidebarPathProblem,
      };
      return;
    }
    refused(error);
  } finally {
    busy.value = false;
  }
};

const removeShortcut = async () => {
  const current = shortcutEditing.value;
  if (!current) {
    return;
  }

  const started = session;
  clearTimeout(retryTimer);
  busy.value = true;
  try {
    await deleteShortcut(current.shortcut_id);
    if (started === session) {
      shortcutOpen.value = false;
    }
  } catch (error) {
    if (started === session && problemOf(error) === "not_loaded") {
      sendAgainLater(removeShortcut);
      return;
    }
    refused(error);
  } finally {
    busy.value = false;
  }
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <p class="text-sm text-muted">{{ t("sidebar_page.intro") }}</p>

    <UAlert
      color="info"
      variant="soft"
      icon="i-mdi-account-group-outline"
      :title="t('sidebar_page.everybody')"
      data-everybody
    />

    <SidebarOwnItems />

    <PanelCard
      :title="t('sidebar_page.shortcuts.title')"
      icon="i-mdi-link-variant"
      data-shortcuts
    >
      <template #aside>
        <UButton
          size="xs"
          variant="soft"
          icon="i-mdi-plus"
          :disabled="!loaded || problem !== undefined"
          data-add
          @click="shortcutEditing = null"
        >
          {{ t("sidebar_page.shortcuts.add") }}
        </UButton>
      </template>

      <p
        class="border-b border-muted px-4 py-3 text-[13px]/snug text-muted sm:px-5"
      >
        {{ t("sidebar_page.shortcuts.intro") }}
      </p>

      <UAlert
        v-if="problem"
        color="warning"
        variant="soft"
        icon="i-mdi-ghost-off-outline"
        class="rounded-none"
        :title="t(`sidebar_page.problems.${problem}`)"
        data-problem
      />

      <SidebarRow
        v-for="shortcut in shortcuts"
        :key="shortcut.shortcut_id"
        :name="shortcut.title"
        :icon="shortcut.icon"
        :path="shortcut.path"
        :require-admin="shortcut.require_admin"
        :not-in-sidebar="!shortcut.registered"
        :edit-label="
          t('sidebar_page.shortcuts.edit_label', { name: shortcut.title })
        "
        :data-shortcut="shortcut.shortcut_id"
        @edit="shortcutEditing = shortcut"
      />

      <p
        v-if="loaded && !problem && shortcuts.length === 0"
        class="px-4 py-6 text-center text-[13px] text-muted sm:px-5"
        data-no-shortcuts
      >
        {{ t("sidebar_page.shortcuts.empty") }}
      </p>
    </PanelCard>

    <PanelCard
      :title="t('sidebar_page.items.title')"
      icon="i-mdi-menu"
      data-items
    >
      <p
        class="border-b border-muted px-4 py-3 text-[13px]/snug text-muted sm:px-5"
      >
        {{ t("sidebar_page.items.intro") }}
      </p>

      <SidebarRow
        v-for="item in items"
        :key="item.urlPath"
        :name="item.name"
        :icon="item.icon"
        :path="item.urlPath"
        :hidden="!item.shown"
        :require-admin="item.requireAdmin"
        :edit-label="t('sidebar_page.items.edit_title', { name: item.name })"
        @edit="editingPath = item.urlPath"
      />
    </PanelCard>

    <SidebarItemDialog
      v-model:open="itemOpen"
      :item="editing"
      :busy="busy"
      @save="saveItem"
    />

    <SidebarShortcutDialog
      v-model:open="shortcutOpen"
      :shortcut="shortcutEditing ?? undefined"
      :busy="busy || waiting"
      :refusal="refusal"
      @save="saveShortcut"
      @remove="removeShortcut"
    />
  </div>
</template>
