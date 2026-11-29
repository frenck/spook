<script setup lang="ts">
/**
 * Overview: how things are, at a glance. What Spook found, by severity, and
 * which Spook is running.
 */
import { SEVERITIES } from "@spook/shared/repairs";
import { computed } from "vue";
import PanelCard from "../components/PanelCard.vue";
import SpookGhost from "../components/SpookGhost.vue";
import { useSpookIssues } from "../composables/issues";
import { useSpookRules } from "../composables/rules";
import { useSpookInfo } from "../composables/spook-info";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { MOODS, stateOf } from "../mood";

const hass = useHass();
const t = useStrings();
const { loaded, problem, counts, ignored } = useSpookIssues();
const info = useSpookInfo();
const { loaded: rulesLoaded, problem: rulesProblem, rules } = useSpookRules();

const state = computed(() => stateOf(counts.value));
const dark = computed(() => hass.value.themes.darkMode);
const rulesOn = computed(
  () => rules.value.filter((rule) => rule.enabled).length,
);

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
        </div>
        <div class="flex flex-col items-end gap-2">
          <UButton
            v-if="state !== 'clear'"
            to="/repairs"
            :color="state === 'error' ? 'error' : 'primary'"
            icon="i-mdi-wrench-outline"
          >
            {{ t("overview.show_repairs") }}
          </UButton>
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
        v-if="rulesLoaded && !rulesProblem"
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
