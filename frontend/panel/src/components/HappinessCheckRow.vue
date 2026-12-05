<script setup lang="ts">
/**
 * One check of Spook's happiness: what it looks at, and where it stands.
 *
 * In a list across the lenses it says which lens it is in, and what it
 * would add to the number instead of its state. With the way, it links to
 * where it gets solved.
 */
import type {
  HappinessCheck,
  HappinessCheckState,
} from "@spook/shared/websocket/happiness-subscribe";
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import { checkStrings, keptPercent } from "../happiness";
import HappinessWay from "./HappinessWay.vue";

const props = defineProps<{
  checkKey: string;
  check: HappinessCheck;
  /** The name of its lens, for a list across the lenses. */
  lens?: string;
  /**
   * In a list of findings, where every check found something: what passing
   * would add to the number, in place of the state.
   */
  finding?: boolean;
  /** Where it gets solved. */
  showWay?: boolean;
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

const look = computed(() => {
  // A noticed check found something worth a look, never something broken.
  if (props.check.noticed) {
    return { icon: "i-mdi-eye-outline", color: "text-dimmed" };
  }
  return (
    STATES[props.check.state] ?? {
      icon: "i-mdi-help-circle-outline",
      color: "text-dimmed",
    }
  );
});

// A gain of 0 says nothing worth showing: a small check in a full lens, or
// one under another check's cap.
const gain = computed(() =>
  props.finding && props.check.gain ? props.check.gain : undefined,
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
      <div
        v-if="lens"
        class="font-mono text-[10px] tracking-wide text-dimmed uppercase"
        data-check-lens
      >
        {{ lens }}
      </div>
      <div class="text-[13px] text-highlighted">{{ name }}</div>
      <div v-if="description" class="text-xs/relaxed text-muted">
        {{ description }}
      </div>
      <HappinessWay v-if="showWay" :check-key="checkKey" :check="check" />
    </div>
    <span
      v-if="gain"
      class="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold whitespace-nowrap text-primary tabular-nums"
      :title="t('happiness.cheer.gain_title')"
      data-gain
    >
      {{ t("happiness.cheer.gain", { gain }) }}
    </span>
    <span
      v-else-if="!finding"
      class="shrink-0 font-mono text-[11px] whitespace-nowrap"
      :class="check.state === 'failed' ? 'text-warning' : 'text-dimmed'"
    >
      {{ stateText }}
    </span>
  </li>
</template>
