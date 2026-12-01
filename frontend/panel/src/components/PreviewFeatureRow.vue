<script setup lang="ts">
/**
 * One of Spook's preview features: what it does, where to read about it,
 * and its switch. The same switch as in Home Assistant's Labs.
 */
import { computed } from "vue";
import { usePreviewFeatureStrings, useStrings } from "../composables/strings";
import { boldParts, type PreviewFeature } from "../labs";

const props = defineProps<{
  feature: PreviewFeature;
  /** A switch of this feature is under way: it waits for the answer. */
  busy: boolean;
}>();
const emit = defineEmits<{ switch: [enabled: boolean] }>();

const t = useStrings();
const labs = usePreviewFeatureStrings();

// A feature newer than the strings goes by its key rather than by nothing.
const name = computed(
  () =>
    labs(`${props.feature.preview_feature}.name`) ||
    props.feature.preview_feature,
);
const description = computed(() =>
  boldParts(labs(`${props.feature.preview_feature}.description`)),
);
</script>

<template>
  <div
    class="flex gap-3.5 border-b border-muted px-4 py-3.5 transition-colors last:border-b-0 hover:bg-muted sm:px-5"
    :data-feature="feature.preview_feature"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-full transition-colors"
      :class="
        feature.enabled
          ? 'bg-primary/10 text-primary'
          : 'bg-elevated text-dimmed'
      "
    >
      <UIcon name="i-mdi-flask-outline" class="size-4.5" />
    </span>

    <div class="min-w-0 flex-1">
      <div class="mb-0.5 text-sm font-medium text-highlighted" data-name>
        {{ name }}
      </div>
      <p class="text-[13px]/snug text-muted" data-description>
        <template v-for="(part, index) in description" :key="index">
          <strong v-if="part.bold" class="font-semibold text-default">{{
            part.text
          }}</strong>
          <template v-else>{{ part.text }}</template>
        </template>
      </p>
      <div class="mt-1 font-mono text-[11px] break-all text-dimmed">
        {{ feature.preview_feature }}
      </div>
    </div>

    <div class="flex shrink-0 items-start gap-2">
      <UButton
        v-if="feature.learn_more_url"
        :href="feature.learn_more_url"
        target="_blank"
        rel="noreferrer"
        external
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-mdi-book-open-variant"
        :aria-label="t('settings_page.documentation')"
        :title="t('settings_page.documentation')"
        data-docs
      />
      <span
        class="mt-0.5 hidden min-w-6.5 text-right font-mono text-[11px] sm:inline"
        :class="feature.enabled ? 'text-primary' : 'text-dimmed'"
        aria-hidden="true"
      >
        {{ feature.enabled ? t("rules_page.on") : t("rules_page.off") }}
      </span>
      <USwitch
        :model-value="feature.enabled"
        :loading="busy"
        loading-icon="i-mdi-loading"
        :disabled="busy"
        :aria-label="name"
        class="mt-0.5"
        @update:model-value="(value: boolean) => emit('switch', value)"
      />
    </div>
  </div>
</template>
