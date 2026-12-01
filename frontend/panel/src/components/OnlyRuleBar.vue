<script setup lang="ts">
/**
 * Says a page shows one rule only, like after following a check of Spook's
 * happiness here, and leads back to everything.
 */
import { computed } from "vue";
import { useStrings } from "../composables/strings";

const props = defineProps<{
  rule: string;
  /** The page without the rule, like `/rules`. */
  everything: string;
  /** What leads back, like "Show all rules". */
  label: string;
}>();

const t = useStrings();

// A rule this panel has no name for goes by its ID.
const name = computed(() => t(`rules.${props.rule}.name`) || props.rule);
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-default bg-default px-4 py-2.5 text-[13px] shadow-xs"
    data-only-rule
  >
    <UIcon name="i-mdi-filter-outline" class="size-4 text-primary" />
    <span class="min-w-0 flex-1 text-highlighted">
      {{ t("rule_filter.only", { name }) }}
    </span>
    <UButton
      :to="everything"
      size="xs"
      color="neutral"
      variant="outline"
      icon="i-mdi-close"
      data-only-rule-clear
    >
      {{ label }}
    </UButton>
  </div>
</template>
