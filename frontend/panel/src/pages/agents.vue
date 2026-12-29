<script setup lang="ts">
/**
 * AI agents: what an AI agent may do in this home through Spook. A count
 * first, then a switch to let agents only look and one for whether Spook
 * asks them to say it helped, then every group of what they can do,
 * closed, and last what the people of this home tell them.
 *
 * Only what this home has an integration for shows, so the groups and the
 * counts come from Spook's answer, never from a list of its own.
 */
import type { AgentToolsChanges } from "@spook/shared/websocket/agent-tools-update";
import { computed, ref } from "vue";
import {
  countHandedOut,
  groupTools,
  matchesSearch,
  type AgentGroup,
} from "../agent-tools";
import AgentInstructions from "../components/AgentInstructions.vue";
import AgentToolGroup from "../components/AgentToolGroup.vue";
import PanelCard from "../components/PanelCard.vue";
import { useAgentTools } from "../composables/agent-tools";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { AGENTS_ICON } from "../spook-icons";

definePage({ path: "/settings/agents" });

const hass = useHass();
const t = useStrings();
const toast = useToast();
const { answer, problem, busy, update } = useAgentTools();

const search = ref("");
// The groups somebody opened. Not kept: the page opens calm, all closed.
const opened = ref(new Set<string>());

// A tool without a title of its own, like one newer than these strings,
// never shows its name: that is for Spook, not for people.
const titleOf = (name: string) =>
  t(`agents_page.tools.${name.replace(/^spook__/, "")}`) ||
  t("agents_page.unknown_tool");

const groupName = (key: string) =>
  t(`agents_page.groups.${key}.name`) || t("agents_page.unknown_group");

const groups = computed(() =>
  answer.value
    ? groupTools(answer.value, titleOf, groupName, hass.value.language)
    : [],
);

const count = computed(() =>
  answer.value ? countHandedOut(answer.value) : { on: 0, total: 0 },
);

const searching = computed(() => search.value.trim() !== "");

// Every group with a tool the search keeps. While searching, a group with
// a match is open, and shows only what matched.
const shown = computed(() =>
  groups.value
    .map((group) => ({
      group,
      tools: group.tools.filter((tool) =>
        matchesSearch(tool, group, search.value),
      ),
    }))
    .filter(({ tools }) => tools.length > 0),
);

const isOpen = (group: AgentGroup) =>
  searching.value || opened.value.has(group.key);

const toggle = (group: AgentGroup) => {
  const next = new Set(opened.value);
  if (isOpen(group)) {
    next.delete(group.key);
  } else {
    next.add(group.key);
  }
  opened.value = next;
};

const change = async (key: string, changes: AgentToolsChanges) => {
  try {
    await update(key, changes);
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("agents_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
};

// The instructions say why themselves, under the field: no toast.
const saveInstructions = (instructions: string) =>
  update("instructions", { instructions });
</script>

<template>
  <div class="flex flex-col gap-6">
    <UAlert
      v-if="problem"
      :color="problem === 'not_supported' ? 'neutral' : 'warning'"
      variant="soft"
      :icon="AGENTS_ICON"
      :title="t(`agents_page.problems.${problem}`)"
      data-problem
    />

    <!-- Stays once it showed, with a problem above it: what somebody was
         typing for the agents is not thrown away over a reconnect. -->
    <template v-if="answer">
      <p class="text-sm text-muted">{{ t("agents_page.intro") }}</p>

      <PanelCard
        :title="t('agents_page.summary', count)"
        :icon="AGENTS_ICON"
        data-summary
      >
        <div class="flex items-center gap-6 px-4 py-3.5 sm:px-5">
          <div class="min-w-0 flex-1">
            <label
              for="spook-agents-look-only"
              class="mb-0.5 block text-sm font-medium text-highlighted"
            >
              {{ t("agents_page.look_only.name") }}
            </label>
            <p
              id="spook-agents-look-only-description"
              class="text-[13px]/snug text-muted"
            >
              {{ t("agents_page.look_only.description") }}
            </p>
          </div>
          <USwitch
            id="spook-agents-look-only"
            :model-value="answer.look_only"
            :loading="busy.has('look_only')"
            loading-icon="i-mdi-loading"
            :disabled="busy.has('look_only')"
            aria-describedby="spook-agents-look-only-description"
            data-look-only
            @update:model-value="
              (value: boolean) => change('look_only', { look_only: value })
            "
          />
        </div>
        <div
          class="flex items-center gap-6 border-t border-default px-4 py-3.5 sm:px-5"
        >
          <div class="min-w-0 flex-1">
            <label
              for="spook-agents-ask-credit"
              class="mb-0.5 block text-sm font-medium text-highlighted"
            >
              {{ t("agents_page.ask_credit.name") }}
            </label>
            <p
              id="spook-agents-ask-credit-description"
              class="text-[13px]/snug text-muted"
            >
              {{ t("agents_page.ask_credit.description") }}
            </p>
          </div>
          <USwitch
            id="spook-agents-ask-credit"
            :model-value="answer.ask_credit"
            :loading="busy.has('ask_credit')"
            loading-icon="i-mdi-loading"
            :disabled="busy.has('ask_credit')"
            aria-describedby="spook-agents-ask-credit-description"
            data-ask-credit
            @update:model-value="
              (value: boolean) => change('ask_credit', { ask_credit: value })
            "
          />
        </div>
      </PanelCard>

      <UInput
        v-model="search"
        icon="i-mdi-magnify"
        type="search"
        :placeholder="t('agents_page.search')"
        :aria-label="t('agents_page.search')"
        data-search
      />

      <div
        v-if="shown.length > 0"
        class="overflow-hidden rounded-lg border border-default bg-default shadow-xs"
        data-groups
      >
        <AgentToolGroup
          v-for="{ group, tools } in shown"
          :key="group.key"
          :group="group"
          :description="t(`agents_page.groups.${group.key}.description`)"
          :shown="tools"
          :open="isOpen(group)"
          :busy="busy"
          @toggle="toggle(group)"
          @switch-group="
            (on) =>
              change(`group:${group.key}`, { groups: { [group.key]: on } })
          "
          @switch-tool="
            (name, on) => change(`tool:${name}`, { tools: { [name]: on } })
          "
        />
      </div>
      <p
        v-else
        class="rounded-lg border border-default bg-default px-5 py-9 text-center text-sm text-muted shadow-xs"
        data-empty
      >
        {{ t("agents_page.empty") }}
      </p>

      <AgentInstructions
        :saved="answer.instructions"
        :save="saveInstructions"
      />
    </template>
  </div>
</template>
