<script setup lang="ts">
/**
 * Every tool Spook hands AI agents, by group, to search through: what it is
 * called on the AI agents page of Spook's panel, what it does, what it can do
 * to the house, whether it asks first, and the integration it needs.
 *
 * Written as `::ai-agent-tools` in the Markdown. The groups come along when
 * the site builds, see `modules/ai-agent-tools.ts`: what the code says about
 * each tool, with the sentence people wrote for it in this language.
 */
const props = defineProps<{ groups?: AgentToolGroup[] }>();

const { t } = useI18n();

// The colors of the badges on the AI agents page of Spook's panel.
const KIND_COLORS: Record<AgentToolKind, "success" | "warning" | "error"> = {
  looks: "success",
  changes: "warning",
  removes: "error",
};

const search = ref("");

// Every word has to be in there somewhere, so "delete dashboard" finds
// "Delete a dashboard", and "statistics" finds what fixes them. The name
// Spook gives a tool is in there too, unseen, for whoever saw it in a reply
// of their AI agent: as it is, so `find_usages` finds it, and in words.
const words = computed(() =>
  search.value.toLowerCase().split(/\s+/).filter(Boolean),
);

const groups = computed(() =>
  (props.groups ?? []).map((group) => ({
    ...group,
    tools: group.tools.map((tool) => ({
      ...tool,
      content: { body: { type: "minimark", value: [["p", {}, ...tool.body]] } },
      searchable: [
        tool.title,
        tool.text,
        tool.needs ?? "",
        group.title,
        tool.name,
        tool.name.replace(/^spook__/, "").replaceAll("_", " "),
      ]
        .join("\n")
        .toLowerCase(),
    })),
  })),
);

const total = computed(() =>
  groups.value.reduce((count, group) => count + group.tools.length, 0),
);

const shown = computed(() =>
  groups.value
    .map((group) => ({
      ...group,
      tools: group.tools.filter((tool) =>
        words.value.every((word) => tool.searchable.includes(word)),
      ),
    }))
    .filter((group) => group.tools.length),
);

const shownCount = computed(() =>
  shown.value.reduce((count, group) => count + group.tools.length, 0),
);
</script>

<template>
  <div class="not-prose my-8">
    <div class="flex items-center gap-3">
      <UInput
        v-model="search"
        icon="i-mdi-magnify"
        size="lg"
        :placeholder="t('agentTools.find')"
        :aria-label="t('agentTools.find')"
        class="flex-1"
        :ui="{ trailing: 'pe-1' }"
      >
        <template v-if="search" #trailing>
          <UButton
            color="neutral"
            variant="link"
            size="sm"
            icon="i-mdi-close"
            :aria-label="t('reference.clear')"
            @click="search = ''"
          />
        </template>
      </UInput>
      <p
        class="shrink-0 font-mono text-xs uppercase tracking-[0.1em] text-muted"
        aria-live="polite"
      >
        <template v-if="search">
          {{ t("reference.shown", { shown: shownCount, total }) }}
        </template>
        <template v-else>
          {{ t("agentTools.count", { count: total }, total) }}
        </template>
      </p>
    </div>

    <section
      v-for="group in shown"
      :key="group.id"
      :aria-labelledby="group.id"
      class="mt-10"
    >
      <h2
        :id="group.id"
        class="group/heading scroll-mt-[calc(var(--ui-header-height)+1.5rem)] font-display text-2xl font-bold text-highlighted"
      >
        <a :href="`#${group.id}`" class="inline-flex items-center gap-1.5">
          {{ group.title }}
          <UIcon
            name="i-mdi-pound"
            class="size-5 text-dimmed opacity-0 transition-opacity group-hover/heading:opacity-100"
          />
        </a>
      </h2>
      <p class="mt-1 mb-4 text-muted">{{ group.description }}</p>

      <ul
        class="divide-y divide-default overflow-hidden rounded-xl border border-default"
      >
        <li
          v-for="tool in group.tools"
          :key="tool.name"
          class="px-4 py-3.5 sm:px-5"
        >
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <p class="min-w-0 font-semibold text-highlighted">
              {{ tool.title }}
            </p>
            <span class="flex flex-wrap gap-1.5">
              <UBadge
                :color="KIND_COLORS[tool.kind]"
                variant="soft"
                size="sm"
                :label="t(`agentTools.kinds.${tool.kind}`)"
              />
              <UBadge
                v-if="tool.asksFirst"
                color="neutral"
                variant="outline"
                size="sm"
                icon="i-mdi-hand-back-left-outline"
                :label="t('agentTools.asksFirst')"
              />
              <UBadge
                v-if="tool.needs"
                color="neutral"
                variant="soft"
                size="sm"
                icon="i-mdi-puzzle-outline"
                :label="t('agentTools.needs', { integration: tool.needs })"
              />
            </span>
          </div>

          <ContentRenderer
            :value="tool.content"
            class="mt-1.5 text-[15px]/6 text-muted *:my-0 *:leading-6"
          />
        </li>
      </ul>
    </section>

    <p v-if="!shown.length" class="py-12 text-center text-muted">
      {{ t("agentTools.none") }}
    </p>
  </div>
</template>
