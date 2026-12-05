<script setup lang="ts">
/**
 * One thing Spook keeps out: what it is, whether it is on Spook's own list,
 * carries its label, or both. Off the list with one button, no questions:
 * putting it back is one more. The label comes off in Home Assistant, which
 * this links to.
 */
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import { KIND_ICONS, opens, pathOf, type ExcludedThing } from "../exclusions";
import {
  navigateInHomeAssistant,
  openEntitySettingsInHomeAssistant,
} from "../hass";

const props = defineProps<{ thing: ExcludedThing; busy: boolean }>();
const emit = defineEmits<{ remove: [] }>();

const t = useStrings();

const path = computed(() => pathOf(props.thing));

// A floor, an area or a device reaches what is in it.
const reaches = computed(
  () =>
    props.thing.known && ["floor", "area", "device"].includes(props.thing.kind),
);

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
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          class="text-sm font-medium break-all text-highlighted"
          :class="{ 'font-mono text-[13px]': thing.raw }"
          data-name
        >
          {{ thing.name }}
        </span>
        <UBadge
          v-if="thing.viaLabel"
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-mdi-ghost-off"
          data-via-label
        >
          {{ t("exclusions_page.via_label") }}
        </UBadge>
      </div>
      <p v-if="reaches" class="text-[13px]/snug text-muted" data-everything>
        {{ t("exclusions_page.everything_in_it") }}
      </p>
      <p
        v-else-if="!thing.known"
        class="text-[13px]/snug text-muted"
        data-not-loaded
      >
        {{
          thing.kind === "entity"
            ? t("exclusions_page.not_loaded")
            : t("exclusions_page.nothing_has_it")
        }}
      </p>
      <div
        v-if="thing.detail"
        class="mt-0.5 text-xs break-all text-muted"
        :class="{ 'font-mono': thing.kind !== 'device' }"
        data-detail
      >
        {{ thing.detail }}
      </div>
    </div>

    <div class="flex shrink-0 items-start gap-1">
      <UButton
        v-if="opens(thing.kind)"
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
      <UButton
        v-if="thing.listed"
        size="xs"
        variant="soft"
        color="neutral"
        icon="i-mdi-close"
        :loading="busy"
        loading-icon="i-mdi-loading"
        :disabled="busy"
        data-remove
        @click="emit('remove')"
      >
        {{ t("exclusions_page.remove") }}
      </UButton>
    </div>
  </div>
</template>
