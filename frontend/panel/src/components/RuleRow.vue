<script setup lang="ts">
/** One of Spook's rules: what it looks for, what it found, and its switch. */
import { useStrings } from "../composables/strings";
import type { DescribedRule } from "../rules";

defineProps<{
  rule: DescribedRule;
  icon: string;
  /** A switch of this rule is under way: it waits for the answer. */
  busy: boolean;
}>();
const emit = defineEmits<{ switch: [enabled: boolean] }>();

const t = useStrings();
</script>

<template>
  <div
    class="flex gap-3.5 border-b border-muted px-4 py-3.5 transition-colors last:border-b-0 hover:bg-muted sm:px-5"
    :data-rule="rule.rule_id"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-full transition-colors"
      :class="
        rule.enabled ? 'bg-primary/10 text-primary' : 'bg-elevated text-dimmed'
      "
    >
      <UIcon :name="icon" class="size-4.5" />
    </span>

    <div class="min-w-0 flex-1">
      <div class="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="text-sm font-medium text-highlighted" data-name>
          {{ rule.name }}
        </span>
        <UBadge
          v-if="rule.open_issues"
          color="warning"
          variant="soft"
          size="sm"
          data-open
        >
          {{ t("rules_page.open_issues", { count: rule.open_issues }) }}
        </UBadge>
        <UBadge
          v-if="rule.ignored_issues"
          color="neutral"
          variant="soft"
          size="sm"
          data-ignored
        >
          {{ t("rules_page.ignored_issues", { count: rule.ignored_issues }) }}
        </UBadge>
      </div>
      <p class="text-[13px]/snug text-muted">{{ rule.description }}</p>
      <div class="mt-1 font-mono text-[11px] break-all text-dimmed">
        {{ rule.rule_id }}
      </div>
    </div>

    <div class="flex shrink-0 items-start gap-2">
      <UButton
        v-if="rule.documentation_url"
        :href="rule.documentation_url"
        target="_blank"
        rel="noreferrer"
        external
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-mdi-book-open-variant"
        :aria-label="t('rules_page.documentation')"
        :title="t('rules_page.documentation')"
      />
      <span
        class="mt-0.5 hidden w-6.5 text-right font-mono text-[11px] sm:inline"
        :class="rule.enabled ? 'text-primary' : 'text-dimmed'"
        aria-hidden="true"
      >
        {{ rule.enabled ? t("rules_page.on") : t("rules_page.off") }}
      </span>
      <USwitch
        :model-value="rule.enabled"
        :loading="busy"
        loading-icon="i-mdi-loading"
        :disabled="busy"
        :aria-label="rule.name"
        class="mt-0.5"
        @update:model-value="(value: boolean) => emit('switch', value)"
      />
    </div>
  </div>
</template>
