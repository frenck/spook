<script setup lang="ts">
/**
 * One check of Spook's happiness: what it looks at, and where it stands.
 */
import type {
  HappinessCheck,
  HappinessCheckState,
} from "@spook/shared/websocket/happiness-subscribe";
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import { checkStrings, keptPercent } from "../happiness";

const props = defineProps<{
  checkKey: string;
  check: HappinessCheck;
}>();

const t = useStrings();

const STATES: Record<HappinessCheckState, { icon: string; color: string }> = {
  passed: { icon: "i-mdi-check-circle-outline", color: "text-success" },
  failed: { icon: "i-mdi-alert-circle-outline", color: "text-warning" },
  off: { icon: "i-mdi-toggle-switch-off-outline", color: "text-dimmed" },
  ignored: { icon: "i-mdi-eye-off-outline", color: "text-dimmed" },
  could_not_look: { icon: "i-mdi-help-circle-outline", color: "text-dimmed" },
  nothing_to_look_at: {
    icon: "i-mdi-minus-circle-outline",
    color: "text-dimmed",
  },
};

const strings = computed(() => checkStrings(props.checkKey, props.check));

// A check a newer Spook added, without strings in this panel yet, goes by
// its key rather than by nothing.
const name = computed(() => t(`${strings.value}.name`) || props.checkKey);
const description = computed(() => t(`${strings.value}.description`));

const look = computed(
  () =>
    STATES[props.check.state] ?? {
      icon: "i-mdi-help-circle-outline",
      color: "text-dimmed",
    },
);

const stateText = computed(() => {
  const kept = keptPercent(props.check);
  if (kept !== undefined) {
    return t("happiness.lenses.kept", { percent: kept });
  }
  return t(`happiness.states.${props.check.state}`) || props.check.state;
});
</script>

<template>
  <li
    class="flex items-start gap-3 px-4 py-2.5 sm:px-5"
    :data-check="checkKey"
    :data-check-state="check.state"
  >
    <UIcon
      :name="look.icon"
      class="mt-0.5 size-4 shrink-0"
      :class="look.color"
    />
    <div class="min-w-0 flex-1">
      <div class="text-[13px] text-highlighted">{{ name }}</div>
      <div v-if="description" class="text-xs/relaxed text-muted">
        {{ description }}
      </div>
    </div>
    <span
      class="shrink-0 font-mono text-[11px] whitespace-nowrap"
      :class="check.state === 'failed' ? 'text-warning' : 'text-dimmed'"
    >
      {{ stateText }}
    </span>
  </li>
</template>
