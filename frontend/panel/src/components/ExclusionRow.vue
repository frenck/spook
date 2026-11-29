<script setup lang="ts">
/**
 * One thing that carries Spook's label: what it is, and a way to where the
 * label comes off in Home Assistant.
 */
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import { KIND_ICONS, pathOf, type ExcludedThing } from "../exclusions";
import {
  navigateInHomeAssistant,
  openEntitySettingsInHomeAssistant,
} from "../hass";

const props = defineProps<{ thing: ExcludedThing }>();

const t = useStrings();

const path = computed(() => pathOf(props.thing));

const open = (event: MouseEvent) => {
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }

  const opened = path.value
    ? navigateInHomeAssistant(path.value)
    : openEntitySettingsInHomeAssistant(props.thing.id);
  if (opened) {
    event.preventDefault();
  }
};
</script>

<template>
  <div
    class="flex gap-3.5 border-b border-muted px-4 py-3.5 last:border-b-0 sm:px-5"
    :data-thing="thing.id"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-full"
      :class="
        thing.known ? 'bg-primary/10 text-primary' : 'bg-elevated text-dimmed'
      "
    >
      <UIcon :name="KIND_ICONS[thing.kind]" class="size-4.5" />
    </span>

    <div class="min-w-0 flex-1">
      <div class="text-sm font-medium break-words text-highlighted" data-name>
        {{ thing.name }}
      </div>
      <p
        v-if="thing.kind !== 'entity'"
        class="text-[13px]/snug text-muted"
        data-everything
      >
        {{ t("exclusions_page.everything_in_it") }}
      </p>
      <p
        v-else-if="!thing.known"
        class="text-[13px]/snug text-muted"
        data-not-loaded
      >
        {{ t("exclusions_page.not_loaded") }}
      </p>
      <div
        v-if="thing.detail"
        class="mt-0.5 font-mono text-[11px] break-all text-dimmed"
        data-detail
      >
        {{ thing.detail }}
      </div>
    </div>

    <div class="flex shrink-0 items-start">
      <UButton
        :href="path"
        :external="path !== undefined"
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-mdi-open-in-new"
        :aria-label="t(`exclusions_page.open.${thing.kind}`)"
        :title="t(`exclusions_page.open.${thing.kind}`)"
        data-open
        @click="open"
      />
    </div>
  </div>
</template>
