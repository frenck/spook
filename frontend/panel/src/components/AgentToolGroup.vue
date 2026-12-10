<script setup lang="ts">
/**
 * A group of what AI agents can do: its icon and name, what it is about,
 * how much of it is on, and a switch for all of it. Opened, a row for each
 * tool.
 *
 * The head is a button that opens and closes the group, with the switch
 * next to it and not in it: one press, one thing.
 */
import { useId } from "vue";
import { groupIcon } from "../agent-tool-icons";
import type { AgentGroup, TitledTool } from "../agent-tools";
import { useStrings } from "../composables/strings";
import AgentToolRow from "./AgentToolRow.vue";

defineProps<{
  group: AgentGroup;
  /** One plain sentence on what the group is about. */
  description: string;
  /** The tools to show: all of them, or what a search kept. */
  shown: TitledTool[];
  open: boolean;
  /** What is being switched, like `group:energy` or `tool:<name>`. */
  busy: ReadonlySet<string>;
}>();
const emit = defineEmits<{
  toggle: [];
  switchGroup: [on: boolean];
  switchTool: [name: string, on: boolean];
}>();

const t = useStrings();
const toolsId = useId();
</script>

<template>
  <section
    class="border-b border-muted last:border-b-0"
    :data-agent-group="group.key"
    :data-open="open || undefined"
  >
    <div class="flex items-center gap-3.5 px-4 py-3.5 sm:px-5">
      <button
        type="button"
        class="-m-1 flex min-w-0 flex-1 items-start gap-3 rounded-md p-1 text-start focus-visible:outline-2 focus-visible:outline-primary"
        :aria-expanded="open"
        :aria-controls="toolsId"
        data-toggle
        @click="emit('toggle')"
      >
        <UIcon
          name="i-mdi-chevron-right"
          class="mt-0.5 size-4.5 shrink-0 text-dimmed transition-transform"
          :class="{ 'rotate-90': open }"
        />
        <UIcon
          :name="groupIcon(group.key)"
          class="size-5 shrink-0 text-muted"
          aria-hidden="true"
          data-group-icon
        />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-medium text-highlighted" data-name>
            {{ group.name }}
          </span>
          <span class="mt-0.5 block text-[13px]/snug text-muted">
            {{ description }}
          </span>
          <span class="mt-1 block text-xs text-dimmed" data-count>
            {{
              t("agents_page.group_count", {
                on: group.handedOut,
                total: group.tools.length,
              })
            }}
          </span>
        </span>
      </button>

      <USwitch
        :model-value="group.on"
        :loading="busy.has(`group:${group.key}`)"
        loading-icon="i-mdi-loading"
        :disabled="busy.has(`group:${group.key}`)"
        :aria-label="group.name"
        data-switch-group
        @update:model-value="(value: boolean) => emit('switchGroup', value)"
      />
    </div>

    <div v-if="open" :id="toolsId" data-tools>
      <AgentToolRow
        v-for="tool in shown"
        :key="tool.name"
        :tool="tool"
        :busy="busy.has(`tool:${tool.name}`)"
        @switch="(on) => emit('switchTool', tool.name, on)"
      />
    </div>
  </section>
</template>
