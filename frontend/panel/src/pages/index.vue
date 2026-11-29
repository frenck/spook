<script setup lang="ts">
/**
 * Overview: how things are, at a glance. What Spook found, by severity,
 * when it last looked, and which Spook is running.
 */
import { SEVERITIES } from "@spook/shared/repairs";
import { timeAgo } from "@spook/shared/time";
import { computed } from "vue";
import PanelCard from "../components/PanelCard.vue";
import SpookGhost from "../components/SpookGhost.vue";
import { useSpookIssues } from "../composables/issues";
import { useSpookRules } from "../composables/rules";
import { useNow } from "../composables/now";
import { useSpookInfo } from "../composables/spook-info";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { MOODS, stateOf } from "../mood";
import {
  needsAttention,
  newestLook,
  notLookedYet,
  waitsForFirstLook,
} from "../rule-health";

const hass = useHass();
const t = useStrings();
const { loaded, problem, counts, ignored } = useSpookIssues();
const info = useSpookInfo();
const {
  loaded: rulesLoaded,
  problem: rulesProblem,
  rules,
  asked,
  round,
  inspect,
} = useSpookRules();
const toast = useToast();
const now = useNow();

const state = computed(() => stateOf(counts.value));
const dark = computed(() => hass.value.themes.darkMode);
const rulesOn = computed(
  () => rules.value.filter((rule) => rule.enabled).length,
);

const rulesReady = computed(() => rulesLoaded.value && !rulesProblem.value);

// A rule a look can be asked of, or one that already looks. Without any,
// every rule is switched off, did not set up, or waits for its first look,
// and a press would ask nothing.
const canLook = computed(() =>
  rules.value.some(
    (rule) =>
      rule.state === "set_up" && (rule.looking || !waitsForFirstLook(rule)),
  ),
);

// Pressed, or a look of many rules runs: the button waits for it to end.
// Pressing again would give every rule only one more look after this one,
// so the button does not offer it.
const scanning = computed(
  () => asked.value.size > 0 || round.value !== undefined,
);
const progress = computed(() =>
  round.value
    ? { done: round.value.done.size, total: round.value.rules.size }
    : undefined,
);

const lastLook = computed(() => {
  const newest = newestLook(rules.value);
  return newest
    ? t("rule_health.scan.last_look", {
        time: timeAgo(newest, hass.value.language, now.value),
      })
    : t("rule_health.scan.no_look_yet");
});
const notYet = computed(() => notLookedYet(rules.value));
const attention = computed(
  () => rules.value.filter((rule) => needsAttention(rule)).length,
);

const lookAgain = async () => {
  try {
    await inspect();
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("rule_health.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
};

const cells = computed(() => [
  ...SEVERITIES.map((severity) => ({
    key: severity,
    label: t(`overview.found.${severity}`),
    value: counts.value[severity],
    color: severity === "warning" ? "text-warning" : "text-error",
  })),
  {
    key: "ignored",
    label: t("overview.found.ignored"),
    value: ignored.value.length,
    color: "text-highlighted",
  },
]);
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`problems.${problem}`)"
    />

    <section
      v-if="loaded && !problem"
      class="hero relative overflow-hidden rounded-xl border shadow-lg"
    >
      <div class="relative flex flex-wrap items-center gap-5 px-6 py-5.5">
        <SpookGhost
          :mood="MOODS[state]"
          :size="64"
          :light="!dark"
          class="ghost-glow"
        />
        <div class="min-w-55 flex-1">
          <h2 class="mb-1 text-lg font-bold text-highlighted" data-state-title>
            {{ t(`overview.state.${state}.title`) }}
          </h2>
          <p class="text-sm/relaxed text-muted">
            {{ t(`overview.state.${state}.text`) }}
          </p>
          <div
            v-if="progress"
            class="mt-3 flex max-w-90 items-center gap-3"
            data-progress
          >
            <UProgress
              :model-value="progress.done"
              :max="progress.total"
              size="sm"
              class="flex-1"
            />
            <span
              class="font-mono text-[11px] whitespace-nowrap text-muted tabular-nums"
            >
              {{ t("rule_health.scan.progress", progress) }}
            </span>
          </div>
        </div>
        <div
          class="flex flex-col items-end gap-2 max-sm:w-full max-sm:items-start"
        >
          <div class="flex flex-wrap gap-2">
            <UButton
              v-if="state !== 'clear'"
              to="/repairs"
              :color="state === 'error' ? 'error' : 'neutral'"
              :variant="state === 'error' ? 'solid' : 'outline'"
              icon="i-mdi-wrench-outline"
            >
              {{ t("overview.show_repairs") }}
            </UButton>
            <UButton
              color="primary"
              icon="i-mdi-ghost-outline"
              :loading="scanning"
              loading-icon="i-mdi-loading"
              :disabled="!rulesReady || !canLook || scanning"
              data-scan
              @click="lookAgain"
            >
              {{
                scanning
                  ? t("rule_health.scan.looking")
                  : t("rule_health.scan.look_again")
              }}
            </UButton>
          </div>
          <!-- Each part whole, and the second on a line of its own when a
               phone has no room for both. -->
          <span
            class="flex flex-wrap justify-end gap-x-1 font-mono text-[11px] text-dimmed max-sm:justify-start"
            data-last-look
          >
            <template v-if="rulesReady">
              <span class="whitespace-nowrap">{{ lastLook }}</span>
              <span v-if="notYet > 0" class="whitespace-nowrap">
                · {{ t("rule_health.scan.not_looked_yet", { count: notYet }) }}
              </span>
            </template>
            <span v-else-if="rulesProblem">
              {{ t(`rule_health.scan.problems.${rulesProblem}`) }}
            </span>
          </span>
          <span
            v-if="info"
            class="font-mono text-[11px] whitespace-nowrap text-dimmed"
            data-version
          >
            {{ t("overview.version", { version: info.version }) }}
          </span>
        </div>
      </div>
    </section>

    <PanelCard
      v-if="loaded && !problem"
      :title="t('overview.found.title')"
      icon="i-mdi-ghost-outline"
    >
      <div class="grid grid-cols-2 sm:grid-cols-4">
        <div
          v-for="cell in cells"
          :key="cell.key"
          class="border-muted px-5 py-4 max-sm:nth-[n+3]:border-t max-sm:even:border-s sm:not-first:border-s"
          :data-count="cell.key"
        >
          <div
            class="font-display text-[26px] leading-none font-bold tracking-tight"
            :class="cell.value > 0 ? cell.color : 'text-dimmed'"
          >
            {{ cell.value }}
          </div>
          <div class="mt-1.5 font-mono text-[11px] tracking-wide text-muted">
            {{ cell.label }}
          </div>
        </div>
      </div>
      <RouterLink
        v-if="rulesReady && attention > 0"
        :to="{ path: '/rules', query: { filter: 'attention' } }"
        class="flex items-center gap-2 border-t border-muted px-5 py-3 text-[13px] text-warning transition-colors hover:bg-muted"
        data-attention
      >
        <UIcon name="i-mdi-eye-off-outline" class="size-4" />
        {{ t("rule_health.attention", { count: attention }) }}
        <UIcon name="i-mdi-chevron-right" class="ms-auto size-4" />
      </RouterLink>
      <RouterLink
        v-if="rulesReady"
        to="/rules"
        class="flex items-center gap-2 border-t border-muted px-5 py-3 text-[13px] text-muted transition-colors hover:bg-muted hover:text-highlighted"
        data-rules-on
      >
        <UIcon name="i-mdi-tune-variant" class="size-4 text-primary" />
        {{ t("rules_page.summary", { on: rulesOn, total: rules.length }) }}
        <UIcon name="i-mdi-chevron-right" class="ms-auto size-4" />
      </RouterLink>
    </PanelCard>
  </div>
</template>
