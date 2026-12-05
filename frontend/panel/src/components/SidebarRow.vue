<script setup lang="ts">
/**
 * One item of the sidebar page: what it is called, its icon and path, and
 * what is set about it. One button edits it.
 *
 * The icon is drawn the way the sidebar draws it, with its name in a
 * tooltip. A hidden item is dimmed, and says so with a crossed out eye: not
 * by its colour alone.
 */
import { useStrings } from "../composables/strings";
import HomeAssistantIcon from "./HomeAssistantIcon.vue";

defineProps<{
  name: string;
  /** Like `mdi:hammer`. */
  icon?: string;
  /** Without the leading slash. */
  path: string;
  /**
   * Switched off for everybody. Whoever has it as their default dashboard
   * still gets it: Home Assistant always shows that one.
   */
  hidden?: boolean;
  requireAdmin: boolean;
  /** A shortcut that something else took the path of. */
  notInSidebar?: boolean;
  /** What the edit button says, for a screen reader. */
  editLabel: string;
}>();
const emit = defineEmits<{ edit: [] }>();

const t = useStrings();
</script>

<template>
  <div
    class="flex gap-3.5 border-b border-muted px-4 py-3.5 last:border-b-0 sm:px-5"
    :data-item="path"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-full"
      :class="
        hidden || notInSidebar
          ? 'bg-elevated text-dimmed'
          : 'bg-primary/10 text-primary'
      "
      :title="icon"
      data-icon
    >
      <HomeAssistantIcon :icon="icon" class="size-5" />
    </span>

    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          class="text-sm font-medium break-all"
          :class="hidden ? 'text-dimmed' : 'text-highlighted'"
          data-name
        >
          {{ name }}
        </span>
        <span
          v-if="hidden"
          role="img"
          :aria-label="t('sidebar_page.hidden')"
          :title="t('sidebar_page.hidden')"
          class="flex text-muted"
          data-hidden
        >
          <UIcon
            name="i-mdi-eye-off-outline"
            class="size-4"
            aria-hidden="true"
          />
        </span>
        <UBadge
          v-if="requireAdmin"
          color="neutral"
          variant="outline"
          size="sm"
          data-admin
        >
          {{ t("sidebar_page.admin_only") }}
        </UBadge>
        <UBadge
          v-if="notInSidebar"
          color="warning"
          variant="soft"
          size="sm"
          data-not-in-sidebar
        >
          {{ t("sidebar_page.shortcuts.not_in_sidebar") }}
        </UBadge>
      </div>
      <div class="mt-0.5 font-mono text-xs break-all text-muted" data-detail>
        /{{ path }}
      </div>
    </div>

    <div class="flex shrink-0 items-start">
      <UButton
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-mdi-pencil-outline"
        :aria-label="editLabel"
        :title="editLabel"
        data-edit
        @click="emit('edit')"
      />
    </div>
  </div>
</template>
