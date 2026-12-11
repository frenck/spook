<script setup lang="ts">
/**
 * One check of Spook's happiness: what it looks at, and where it stands.
 *
 * A failing check says what is wrong, not what passing looks like. One of
 * Spook's own rules says what it found, by the title of its worst issue.
 *
 * In a list across the lenses it says which lens it is in, and what it
 * would add to the number instead of its state. With the way, it links to
 * where it gets solved.
 */
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import type {
  HappinessCheck,
  HappinessCheckState,
} from "@spook/shared/websocket/happiness-subscribe";
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import {
  checkStrings,
  countsWhen,
  issuesOfRule,
  keptPercent,
} from "../happiness";
import { useHass } from "../hass";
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
  /** Spook's open issues, to say what one of his own rules found. */
  issues?: readonly RepairsIssue[];
  /**
   * What it found that does not count yet: how many, and from when they
   * do, in place of its description and state. Without a time, the one
   * thing of a few that never counts on its own.
   */
  waiting?: boolean;
}>();

const hass = useHass();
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

// What one of Spook's own rules found, while it fails. Empty while its
// issues are not read yet: then it goes by the rule's name, like when it
// passes.
const found = computed(() =>
  props.check.spook_rule && props.check.state === "failed" && props.issues
    ? issuesOfRule(props.checkKey, props.issues)
    : [],
);

// A failing check goes by its failing name, where it has one. The others
// read the same either way, like "Low disk space". Spook's own rules have
// none: they say what they found.
const failingString = (key: string) =>
  !props.check.spook_rule && props.check.state === "failed"
    ? t(`${strings.value}.failing.${key}`)
    : "";

// A check a newer Spook added, without strings in this panel yet, goes by
// its key rather than by nothing.
const name = computed(() => {
  if (props.waiting) {
    return t(`${strings.value}.name`) || props.checkKey;
  }
  const [worst] = found.value;
  if (worst) {
    return issueTitle(hass.value, worst);
  }
  return failingString("name") || t(`${strings.value}.name`) || props.checkKey;
});
const description = computed(() => {
  if (props.waiting) {
    const howMany = t("happiness.waiting.found", {
      count: props.check.waiting ?? 0,
    });
    if (!props.check.counts_at) {
      return howMany;
    }
    const when = countsWhen(props.check.counts_at, hass.value);
    return `${howMany}. ${t("happiness.waiting.counts_from", { when })}`;
  }
  if (found.value.length) {
    return found.value.length > 1
      ? t("happiness.cheer.more", { count: found.value.length - 1 })
      : "";
  }
  return failingString("description") || t(`${strings.value}.description`);
});

// Waiting without a time: the one low battery of three never counts alone.
const alone = computed(() => props.waiting && !props.check.counts_at);

const look = computed(() => {
  if (props.waiting) {
    return { icon: "i-mdi-timer-sand", color: "text-dimmed" };
  }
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
        class="text-xs font-medium tracking-wide text-muted uppercase"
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
      class="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap text-primary tabular-nums"
      :title="t('happiness.cheer.gain_title')"
      data-gain
    >
      {{ t("happiness.cheer.gain", { gain }) }}
    </span>
    <span
      v-else-if="waiting"
      class="shrink-0 rounded-md bg-elevated px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-muted"
      :title="t(`happiness.waiting.${alone ? 'alone_title' : 'title'}`)"
      data-waiting
    >
      {{ t(`happiness.waiting.${alone ? "alone_badge" : "badge"}`) }}
    </span>
    <span
      v-else-if="!finding"
      class="shrink-0 text-xs whitespace-nowrap"
      :class="check.state === 'failed' ? 'text-warning' : 'text-muted'"
    >
      {{ stateText }}
    </span>
  </li>
</template>
