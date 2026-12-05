<script setup lang="ts">
/**
 * One of Spook's rules: what it looks for, what it found, how its last look
 * went, and its switch.
 */
import { timeAgo } from "@spook/shared/time";
import { computed, onScopeDispose, ref, useId } from "vue";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { healthOf, type RuleHealth } from "../rule-health";
import type { DescribedRule } from "../rules";

const props = defineProps<{
  rule: DescribedRule;
  icon: string;
  /** A switch of this rule is under way: it waits for the answer. */
  busy: boolean;
  /** A look of this rule was asked for, and did not start yet. */
  asked: boolean;
}>();
const emit = defineEmits<{ switch: [enabled: boolean]; inspect: [] }>();

const hass = useHass();
const t = useStrings();
const now = useNow();

// Fine is quiet. What could not look, or failed, stands out.
const LOOKS: Record<
  Exclude<RuleHealth, "switched_off">,
  { icon: string; color: string }
> = {
  looking: { icon: "i-mdi-loading", color: "text-primary" },
  not_looked_yet: { icon: "i-mdi-clock-outline", color: "text-dimmed" },
  fine: { icon: "i-mdi-check-circle-outline", color: "text-dimmed" },
  nothing_to_look_at: {
    icon: "i-mdi-checkbox-blank-circle-outline",
    color: "text-dimmed",
  },
  looked: { icon: "i-mdi-eye-outline", color: "text-dimmed" },
  could_not_look: { icon: "i-mdi-eye-off-outline", color: "text-warning" },
  failed: { icon: "i-mdi-alert-circle-outline", color: "text-error" },
  failed_to_set_up: {
    icon: "i-mdi-alert-octagon-outline",
    color: "text-error",
  },
};

const health = computed(() => healthOf(props.rule, props.asked));
const look = computed(() =>
  health.value === "switched_off" ? undefined : LOOKS[health.value],
);

// While it looks again, the time of the last look is hidden, not gone, and
// its reason stays: the row keeps its height, also where the time wraps to
// a line of its own, and the reason is still all there is.
const time = computed(() =>
  props.rule.last_look
    ? timeAgo(props.rule.last_look.finished, hass.value.language, now.value)
    : undefined,
);
const detail = computed(() => {
  const last = props.rule.last_look;
  return last && last.outcome !== "fine" && props.rule.state === "set_up"
    ? last.detail
    : null;
});

const runs = computed(() => props.rule.state === "set_up");

// A fact about the last look, not a warning: quiet, next to its time.
const leftOut = computed(() =>
  runs.value ? (props.rule.last_look?.left_out ?? 0) : 0,
);

// The entity of a rule about automations is an automation, and says so.
const ENTITY_NAMES = new Set([
  "alert",
  "automation",
  "group",
  "person",
  "scene",
  "script",
]);

// What on Spook's list this check skips, in words: an automation, a
// device, an area, a floor.
const skippable = computed(() =>
  props.rule.excluded_by
    .map((kind) =>
      kind === "entity" && ENTITY_NAMES.has(props.rule.domain)
        ? t(`exclusions_page.entity_names.${props.rule.domain}`)
        : t(`exclusions_page.kind_names.${kind}`),
    )
    .join(", "),
);

// The key and what can be skipped are for the few who look for them: behind
// a button, not a line under every check.
const detailsOpen = ref(false);
const detailsId = useId();

const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
const copyKey = async () => {
  try {
    await navigator.clipboard.writeText(props.rule.rule_id);
  } catch {
    // No clipboard outside a secure page: the key is there to select.
    return;
  }

  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copied.value = false), 2000);
};
onScopeDispose(() => clearTimeout(copiedTimer));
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
      <div
        v-if="look"
        class="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs"
        :class="look.color"
        :data-health="health"
      >
        <UIcon
          :name="look.icon"
          class="size-3.5 shrink-0"
          :class="{ 'animate-spin': health === 'looking' }"
        />
        <span>{{ t(`rule_health.look.${health}`) }}</span>
        <span
          v-if="time"
          class="whitespace-nowrap text-dimmed"
          :class="{ invisible: health === 'looking' }"
          data-time
          >· {{ time }}</span
        >
        <span
          v-if="leftOut > 0"
          class="whitespace-nowrap text-dimmed"
          :class="{ invisible: health === 'looking' }"
          data-left-out
          >· {{ t("exclusions_page.left_out", { count: leftOut }) }}</span
        >
        <UButton
          v-if="runs"
          size="xs"
          variant="ghost"
          color="neutral"
          icon="i-mdi-refresh"
          class="-my-1 p-0.5"
          :ui="{ leadingIcon: 'size-3.5' }"
          :disabled="health === 'looking' || health === 'not_looked_yet'"
          :aria-label="t('rule_health.look_again')"
          :title="t('rule_health.look_again')"
          data-inspect
          @click="emit('inspect')"
        />
      </div>
      <div
        v-if="detail"
        class="mt-0.5 text-xs break-words text-muted"
        data-detail
      >
        {{ detail }}
      </div>
      <div
        v-show="detailsOpen"
        :id="detailsId"
        class="mt-2 flex flex-col gap-1 rounded-md bg-elevated/60 px-3 py-2 text-xs text-muted"
        data-rule-details
      >
        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span>{{ t("rules_page.key") }}</span>
          <code
            class="font-mono break-all text-default select-all"
            data-rule-key
            >{{ rule.rule_id }}</code
          >
          <UButton
            size="xs"
            variant="ghost"
            color="neutral"
            :icon="copied ? 'i-mdi-check' : 'i-mdi-content-copy'"
            class="-my-1 p-0.5"
            :ui="{ leadingIcon: 'size-3.5' }"
            :aria-label="t('rules_page.copy_key')"
            :title="t('rules_page.copy_key')"
            data-copy-key
            @click="copyKey"
          />
          <span role="status" class="text-primary">
            <template v-if="copied">{{ t("rules_page.copied") }}</template>
          </span>
        </div>
        <p v-if="!rule.excludable" data-not-skippable>
          {{ t("rules_page.not_skippable") }}
        </p>
        <p v-else-if="skippable" data-skippable>
          {{ t("rules_page.skippable", { kinds: skippable }) }}
        </p>
      </div>
    </div>

    <div class="flex shrink-0 items-start gap-2">
      <UButton
        size="xs"
        variant="ghost"
        color="neutral"
        :icon="detailsOpen ? 'i-mdi-information' : 'i-mdi-information-outline'"
        :aria-label="t('rules_page.details', { name: rule.name })"
        :title="t('rules_page.details', { name: rule.name })"
        :aria-expanded="detailsOpen"
        :aria-controls="detailsId"
        data-rule-details-toggle
        @click="detailsOpen = !detailsOpen"
      />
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
        class="mt-0.5 hidden min-w-6.5 text-right text-xs sm:inline"
        :class="
          rule.state === 'failed_to_set_up'
            ? 'text-error'
            : rule.enabled
              ? 'text-primary'
              : 'text-dimmed'
        "
        aria-hidden="true"
      >
        {{
          rule.state === "failed_to_set_up"
            ? t("rule_health.not_running")
            : rule.enabled
              ? t("rules_page.on")
              : t("rules_page.off")
        }}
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
