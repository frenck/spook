<script setup lang="ts">
/**
 * The Compose card of the Icons tab: make a new icon of your own from any
 * icon Home Assistant has, with fixed steps like off or a badge.
 *
 * Opened from an icon's detail, it starts from that icon. Opened for one
 * of your composed icons, it starts from its recipe, and saving changes
 * that icon. See `IconComposer.vue` for the composing itself.
 */
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import type { ComposeStart } from "../icon-composing";
import type { ExistingIcons } from "../icon-uploads";
import IconComposer from "./IconComposer.vue";
import PanelCard from "./PanelCard.vue";

const props = defineProps<{
  start?: ComposeStart;
  existing: ExistingIcons;
}>();
const emit = defineEmits<{
  saved: [icon: string];
}>();

const t = useStrings();

// A new start is a new composer: nothing of the one before stays.
const startKey = computed(() =>
  props.start ? `${props.start.editing ?? ""}|${props.start.base}` : "",
);
</script>

<template>
  <PanelCard
    :title="
      start?.editing
        ? t('icons_page.compose.title_editing', {
            icon: `my:${start.editing}`,
          })
        : t('icons_page.compose.title')
    "
    icon="i-mdi-shape-plus-outline"
    data-compose
  >
    <div class="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
      <p class="text-sm text-muted">{{ t("icons_page.compose.intro") }}</p>
      <IconComposer
        :key="startKey"
        :base="start?.base"
        :steps="start?.steps"
        :name="start?.editing"
        :keywords="start?.keywords"
        :editing="start?.editing"
        :existing="existing"
        @saved="(icon) => emit('saved', icon)"
      />
    </div>
  </PanelCard>
</template>
