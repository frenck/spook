<script setup lang="ts">
/**
 * Rules: every rule Spook has, by what it looks at, with a switch each.
 * Switched here, in another tab or by another administrator, it shows up
 * by itself.
 */
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import OnlyRuleBar from "../components/OnlyRuleBar.vue";
import PanelCard from "../components/PanelCard.vue";
import RuleRow from "../components/RuleRow.vue";
import SpookGhost from "../components/SpookGhost.vue";
import { useSpookRules } from "../composables/rules";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { waitsForFirstLook } from "../rule-health";
import {
  groupRules,
  groupSwitch,
  matchesSearch,
  passesFilter,
  RULE_FILTERS,
  type DescribedRule,
  type RuleFilter,
} from "../rules";

const hass = useHass();
const t = useStrings();
const toast = useToast();
const route = useRoute();
const { loaded, problem, rules, busy, setRules, asked, inspect } =
  useSpookRules();

// Overview links here with a filter on, like `?filter=attention`.
const isFilter = (value: unknown): value is RuleFilter =>
  RULE_FILTERS.includes(value as RuleFilter);

const search = ref("");
const filterOf = (value: unknown): RuleFilter =>
  isFilter(value) ? value : "all";
const filter = ref<RuleFilter>(filterOf(route.query.filter));

// Back and forward between `/rules` and `/rules?filter=attention` keep this
// page, and only change the address.
watch(
  () => route.query.filter,
  (value) => {
    filter.value = filterOf(value);
  },
);

// One rule only, like after following a check of Spook's happiness here:
// `?rule=automation_unknown_entity_references`.
const onlyRule = computed(() =>
  typeof route.query.rule === "string" ? route.query.rule : undefined,
);

// What each group looks at, by its domain. A domain without one of its own
// gets the ghost.
const ICONS: Record<string, string> = {
  alert: "i-mdi-alert-outline",
  assist_pipeline: "i-mdi-microphone-message",
  automation: "i-mdi-robot-outline",
  energy: "i-mdi-lightning-bolt-outline",
  group: "i-mdi-google-circles-communities",
  homeassistant: "i-mdi-home-assistant",
  homekit: "i-mdi-home-import-outline",
  lovelace: "i-mdi-view-dashboard-outline",
  notify: "i-mdi-message-badge-outline",
  person: "i-mdi-account-outline",
  proximity: "i-mdi-map-marker-radius-outline",
  recorder: "i-mdi-database-outline",
  scene: "i-mdi-palette-outline",
  script: "i-mdi-script-text-outline",
  template: "i-mdi-code-braces",
};
const iconOf = (domain: string) => ICONS[domain] ?? "i-mdi-ghost-outline";

// A rule of a domain this panel has no name for, like one newer than its
// strings, goes by the domain itself rather than by nothing.
const groupName = (domain: string) =>
  t(`rules_page.groups.${domain}`) || domain;

const described = computed(() =>
  rules.value.map((rule) => ({
    ...rule,
    name: t(`rules.${rule.rule_id}.name`) || rule.rule_id,
    description: t(`rules.${rule.rule_id}.description`),
  })),
);

const lookableOf = (inGroup: DescribedRule[]) =>
  inGroup.filter((rule) => rule.state === "set_up" && !waitsForFirstLook(rule));

const visible = (rule: DescribedRule) =>
  onlyRule.value
    ? rule.rule_id === onlyRule.value
    : passesFilter(rule, filter.value) && matchesSearch(rule, search.value);

// Every group with a rule the search and the filter keep. The count and the
// group switch are about the whole group, not only what shows: "switch all
// off" switches all.
const groups = computed(() =>
  groupRules(described.value, groupName, hass.value.language)
    .map((group) => ({
      ...group,
      shown: group.rules.filter(visible),
      on: group.rules.filter((rule) => rule.enabled).length,
      busy: group.rules.some((rule) => busy.value.has(rule.rule_id)),
      // The rules a look can be asked of. One that waits for its first
      // look lets the ask go, so it is no reason to keep the button on.
      lookable: lookableOf(group.rules).map((rule) => rule.rule_id),
      // Every one of them already looks, or is about to: pressing again
      // would only give each one more look after this one.
      looking: lookableOf(group.rules).every(
        (rule) => rule.looking || asked.value.has(rule.rule_id),
      ),
    }))
    .filter((group) => group.shown.length > 0),
);

const filters = computed(() =>
  RULE_FILTERS.map((value) => ({
    label:
      value === "attention"
        ? t("rule_health.filter")
        : t(`rules_page.filter.${value}`),
    value,
  })),
);

const lookAgain = async (ruleIds: string[]) => {
  try {
    await inspect(ruleIds);
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("rule_health.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
};

const change = async (switches: Record<string, boolean>) => {
  try {
    await setRules(switches);
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("rules_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`rules_page.problems.${problem}`)"
      data-problem
    />

    <template v-if="loaded && !problem">
      <div class="flex flex-col gap-1 text-sm text-muted">
        <p>{{ t("rules_page.intro") }}</p>
        <p data-switching-off>{{ t("rules_page.switching_off") }}</p>
      </div>

      <OnlyRuleBar
        v-if="onlyRule"
        :rule="onlyRule"
        everything="/rules"
        :label="t('rule_filter.all_rules')"
      />
      <div v-else class="flex flex-col gap-3 sm:flex-row sm:items-center">
        <UInput
          v-model="search"
          icon="i-mdi-magnify"
          type="search"
          :placeholder="t('rules_page.search')"
          :aria-label="t('rules_page.search')"
          class="sm:flex-1"
          data-search
        />
        <UTabs
          v-model="filter"
          :items="filters"
          :content="false"
          size="xs"
          color="neutral"
          class="w-full sm:w-auto"
          data-filter
        />
      </div>

      <div
        v-if="groups.length === 0"
        class="rounded-lg border border-default bg-default px-5 py-9 text-center shadow-xs"
        data-empty
      >
        <SpookGhost
          mood="shrug"
          :size="56"
          :light="!hass.themes.darkMode"
          class="mb-3"
        />
        <div class="mb-1 text-sm font-semibold text-highlighted">
          {{ t("rules_page.empty.title") }}
        </div>
        <div class="text-[13px] text-muted">
          {{ t("rules_page.empty.text") }}
        </div>
      </div>

      <PanelCard
        v-for="group in groups"
        :key="group.domain"
        :title="group.name"
        :icon="iconOf(group.domain)"
        :data-group="group.domain"
      >
        <!-- One rule only: the group's count and switches would be about
             rules that do not show. The row has its own. -->
        <template v-if="!onlyRule" #aside>
          <div class="flex items-center gap-2.5">
            <span
              class="font-mono text-[11px] whitespace-nowrap text-dimmed"
              data-count
            >
              {{
                t("rules_page.group_count", {
                  on: group.on,
                  total: group.rules.length,
                })
              }}
            </span>
            <UButton
              v-if="group.lookable.length > 0"
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-mdi-refresh"
              :disabled="group.looking"
              :aria-label="t('rule_health.look_again_group')"
              :title="t('rule_health.look_again_group')"
              data-inspect-group
              @click="lookAgain(group.lookable)"
            />
            <UButton
              size="xs"
              variant="soft"
              color="neutral"
              :loading="group.busy"
              loading-icon="i-mdi-loading"
              :disabled="group.busy"
              data-switch-group
              @click="change(groupSwitch(group))"
            >
              {{
                group.on === group.rules.length
                  ? t("rules_page.switch_all_off")
                  : t("rules_page.switch_all_on")
              }}
            </UButton>
          </div>
        </template>

        <RuleRow
          v-for="rule in group.shown"
          :key="rule.rule_id"
          :rule="rule"
          :icon="iconOf(group.domain)"
          :busy="busy.has(rule.rule_id)"
          :asked="asked.has(rule.rule_id)"
          @switch="(enabled) => change({ [rule.rule_id]: enabled })"
          @inspect="lookAgain([rule.rule_id])"
        />
      </PanelCard>
    </template>
  </div>
</template>
