<script setup lang="ts">
/**
 * One thing an AI agent can do: its title, what it does to the home, and
 * its switch.
 *
 * Held back by its group or by look only, the row dims and counts as off,
 * and its switch keeps its own position: switched back, it is as it was.
 */
import type { AgentToolKind } from "@spook/shared/websocket/agent-tools-list";
import type { TitledTool } from "../agent-tools";
import { useStrings } from "../composables/strings";

defineProps<{
  tool: TitledTool;
  /** A switch of this tool is under way: it waits for the answer. */
  busy: boolean;
}>();
const emit = defineEmits<{ switch: [on: boolean] }>();

const t = useStrings();

const BADGE_COLORS: Record<AgentToolKind, "success" | "warning" | "error"> = {
  looks: "success",
  changes: "warning",
  removes: "error",
};
</script>

<template>
  <div
    class="flex items-center gap-3.5 border-t border-muted py-3 ps-11.5 pe-4 transition-opacity sm:ps-12.5 sm:pe-5"
    :class="{ 'opacity-55': tool.held }"
    :data-agent-tool="tool.name.replace(/^spook__/, '')"
    :data-held="tool.held || undefined"
  >
    <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
      <span class="text-sm text-highlighted" data-title>{{ tool.title }}</span>
      <UBadge
        :color="BADGE_COLORS[tool.kind]"
        variant="soft"
        size="sm"
        :data-kind="tool.kind"
      >
        {{ t(`agents_page.kinds.${tool.kind}`) }}
      </UBadge>
    </div>

    <USwitch
      :model-value="tool.on"
      :loading="busy"
      loading-icon="i-mdi-loading"
      :disabled="busy"
      :aria-label="tool.title"
      @update:model-value="(value: boolean) => emit('switch', value)"
    />
  </div>
</template>
