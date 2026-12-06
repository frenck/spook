<script setup lang="ts">
/**
 * How a picture is traced into an icon: the threshold, the smoothing, and
 * invert. On the card of a picture, under what Spook made of it, and also
 * when Spook could make nothing of it: another threshold may do.
 */
import { useStrings } from "../composables/strings";

defineProps<{
  disabled?: boolean;
}>();

const threshold = defineModel<number>("threshold", { required: true });
const smoothing = defineModel<number>("smoothing", { required: true });
const invert = defineModel<boolean>("invert", { required: true });

const t = useStrings();
</script>

<template>
  <div class="grid gap-4 sm:grid-cols-3" data-trace>
    <div class="flex flex-col gap-2 text-sm">
      <span class="flex items-baseline justify-between gap-2">
        <span class="font-medium text-highlighted">
          {{ t("icons_page.upload.trace.threshold") }}
        </span>
        <span class="font-mono text-xs text-muted tabular-nums">
          {{ threshold }}
        </span>
      </span>
      <USlider
        v-model="threshold"
        :min="1"
        :max="99"
        :disabled="disabled"
        :aria-label="t('icons_page.upload.trace.threshold')"
        data-threshold
      />
      <span class="text-[12px] text-muted">
        {{ t("icons_page.upload.trace.threshold_help") }}
      </span>
    </div>

    <div class="flex flex-col gap-2 text-sm">
      <span class="flex items-baseline justify-between gap-2">
        <span class="font-medium text-highlighted">
          {{ t("icons_page.upload.trace.smoothing") }}
        </span>
        <span class="font-mono text-xs text-muted tabular-nums">
          {{ smoothing }}
        </span>
      </span>
      <USlider
        v-model="smoothing"
        :min="0"
        :max="100"
        :disabled="disabled"
        :aria-label="t('icons_page.upload.trace.smoothing')"
        data-smoothing
      />
      <span class="text-[12px] text-muted">
        {{ t("icons_page.upload.trace.smoothing_help") }}
      </span>
    </div>

    <div class="flex items-start justify-between gap-3 text-sm">
      <span>
        <span class="block font-medium text-highlighted">
          {{ t("icons_page.upload.trace.invert") }}
        </span>
        <span class="text-[12px] text-muted">
          {{ t("icons_page.upload.trace.invert_help") }}
        </span>
      </span>
      <USwitch
        v-model="invert"
        :aria-label="t('icons_page.upload.trace.invert')"
        :disabled="disabled"
        data-invert
      />
    </div>
  </div>
</template>
