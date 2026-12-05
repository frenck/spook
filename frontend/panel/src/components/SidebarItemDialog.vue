<script setup lang="ts">
/**
 * Edits one of Home Assistant's sidebar items: its name, its icon, whether
 * it shows, and whether it is for administrators only. For everybody: Home
 * Assistant keeps one of each per item, not one per user.
 *
 * Only what changed is sent, like Home Assistant's own dialog for
 * dashboards. A name or icon left empty goes back to what the item came
 * with, and so does all of it with one button.
 */
import { computed, ref, watch } from "vue";
import { RESET_ITEM, type SidebarItemChanges } from "../composables/sidebar";
import { useStrings } from "../composables/strings";
import { isIcon, type SidebarItem } from "../sidebar";
import IconPicker from "./IconPicker.vue";

const props = defineProps<{
  item: SidebarItem | undefined;
  /** Whether a change is on its way to Home Assistant. */
  busy: boolean;
}>();
const emit = defineEmits<{ save: [changes: SidebarItemChanges] }>();
const open = defineModel<boolean>("open", { required: true });

const t = useStrings();

const name = ref("");
const icon = ref("");
const shown = ref(true);
const requireAdmin = ref(false);

// What the fields opened with. A change is measured against this, not the
// item as it is now: when another administrator changes the item while
// this dialog is open, a field this one never touched would otherwise send
// the old value back over theirs.
const opened = ref({ name: "", icon: "", shown: true, requireAdmin: false });

// Filled in again for each item the dialog opens on. By its path, not the
// item itself: that is made again with every `hass` Home Assistant sends,
// for any state that changes, and would wipe what somebody is typing.
watch(
  [open, () => props.item?.urlPath],
  ([isOpen]) => {
    const item = props.item;
    if (!isOpen || !item) {
      return;
    }
    opened.value = {
      name: item.name,
      icon: item.icon ?? "",
      shown: item.shown,
      requireAdmin: item.requireAdmin,
    };
    name.value = opened.value.name;
    icon.value = opened.value.icon;
    shown.value = opened.value.shown;
    requireAdmin.value = opened.value.requireAdmin;
  },
  { immediate: true },
);

// Only an icon that changes is checked. One the item has already, like
// `legacy-bell` from an integration, is not sent at all, so it should not
// stand in the way of a new name.
const iconInvalid = computed(
  () =>
    icon.value !== opened.value.icon &&
    icon.value.trim() !== "" &&
    !isIcon(icon.value.trim()),
);

// Whether the icon's menu is open, and what is typed a search: the help
// says it is no icon only once it is a value.
const iconSearching = ref(false);
const iconShownInvalid = computed(
  () => iconInvalid.value && !iconSearching.value,
);

const changes = computed((): SidebarItemChanges => {
  const item = props.item;
  if (!item) {
    return {};
  }

  const before = opened.value;
  const changed: SidebarItemChanges = {};
  // Measured as typed, trimmed only once it changed: a name stored with
  // spaces around it would otherwise count as changed, and be sent over a
  // rename made elsewhere.
  if (!item.fixedName && name.value !== before.name) {
    changed.title = name.value.trim() || null;
  }
  if (icon.value !== before.icon) {
    changed.icon = icon.value.trim() || null;
  }
  if (shown.value !== before.shown) {
    changed.show_in_sidebar = shown.value;
  }
  if (requireAdmin.value !== before.requireAdmin) {
    changed.require_admin = requireAdmin.value;
  }
  return changed;
});

const save = () => {
  // Enter in a field submits the form too, also while the save button
  // waits for the one before.
  if (props.busy || iconInvalid.value) {
    return;
  }
  emit("save", changes.value);
};
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('sidebar_page.items.edit_title', { name: item?.name ?? '' })"
    :description="t('sidebar_page.items.edit_description')"
  >
    <template #body>
      <form
        id="spook-sidebar-item"
        class="flex flex-col gap-4"
        data-item-form
        @submit.prevent="save"
      >
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("sidebar_page.fields.name") }}
          </span>
          <UInput
            v-model="name"
            :disabled="busy || item?.fixedName"
            data-name-field
          />
          <span class="text-[12px] text-muted">
            {{
              item?.fixedName
                ? t("sidebar_page.items.name_fixed")
                : t("sidebar_page.items.name_help")
            }}
          </span>
        </label>

        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("sidebar_page.fields.icon") }}
          </span>
          <IconPicker
            v-model="icon"
            v-model:searching="iconSearching"
            placeholder="mdi:home"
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
              {{ t("sidebar_page.fields.shown") }}
            </span>
            <span class="text-[12px] text-muted">
              {{ t("sidebar_page.items.shown_help") }}
            </span>
          </span>
          <USwitch
            v-model="shown"
            :aria-label="t('sidebar_page.fields.shown')"
            :disabled="busy"
            data-shown-field
          />
        </div>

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
          color="neutral"
          variant="soft"
          icon="i-mdi-restore"
          :disabled="busy"
          data-reset
          @click="emit('save', RESET_ITEM)"
        >
          {{ t("sidebar_page.items.reset") }}
        </UButton>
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
            form="spook-sidebar-item"
            :loading="busy"
            loading-icon="i-mdi-loading"
            :disabled="busy || iconInvalid"
            data-save
          >
            {{ t("sidebar_page.save") }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
