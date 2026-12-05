<script setup lang="ts">
/**
 * What an X-ray page shows when it cannot show the home: why, and after a
 * read that failed, the way to try again. Spook on his way back tries again
 * by himself, so that one gets no button.
 *
 * Keyboard focus is kept: the button stays focusable while it is busy (a
 * disabled button drops the focus to nothing). A retry that finds Spook
 * gone takes the button away, so the focus goes to what it says instead.
 * Once the home is there, the focus goes to the first thing on the page to
 * reach, or to what the page marks as its landing, like the name of the
 * thing it is about.
 */
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import type { RulesProblem } from "../../composables/rules";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import SpookGhost from "../SpookGhost.vue";

const props = defineProps<{
  problem: RulesProblem;
  /** A retry is under way. */
  retrying: boolean;
}>();

const emit = defineEmits<{ retry: [] }>();

const t = useStrings();
const hass = useHass();
const root = useTemplateRef<HTMLElement>("root");
const said = useTemplateRef<HTMLElement>("said");

// A retry that failed leaves the same words. Drawn anew, the live region
// says them again, so a screen reader hears it did not work.
const attempts = ref(0);
watch(
  () => props.retrying,
  (now, before) => {
    if (before && !now) {
      attempts.value++;
    }
  },
);

// Read before the button goes, while it still has the focus.
watch(
  () => props.problem,
  (now, before) => {
    if (
      before === "failed" &&
      now !== "failed" &&
      root.value?.contains(document.activeElement)
    ) {
      void nextTick(() => said.value?.focus({ preventScroll: true }));
    }
  },
  { flush: "pre" },
);

const press = () => {
  if (!props.retrying) {
    emit("retry");
  }
};

/** What gets the focus on the page once the home is there. */
const landingIn = (page: HTMLElement): HTMLElement => {
  const reachable =
    page.querySelector<HTMLElement>("[data-xray-landing]") ??
    page.querySelector<HTMLElement>('[tabindex="0"]') ??
    page.querySelector<HTMLElement>("a[href], button:not([disabled])");
  if (reachable) {
    return reachable;
  }

  page.tabIndex = -1;
  return page;
};

onBeforeUnmount(() => {
  const element = root.value;
  if (!element?.contains(document.activeElement)) {
    return;
  }

  const page = element.closest<HTMLElement>("[data-xray-page]");
  void nextTick(() => {
    if (page?.isConnected) {
      landingIn(page).focus({ preventScroll: true });
    }
  });
});
</script>

<template>
  <div
    ref="root"
    class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    data-xray-problem
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="ghosted" :size="72" />
    <div ref="said" role="status" tabindex="-1" class="outline-none">
      <p :key="attempts" class="text-sm text-muted">
        {{ t(`xray.problems.${problem}`) }}
      </p>
    </div>
    <UButton
      v-if="problem === 'failed'"
      color="neutral"
      variant="outline"
      :icon="retrying ? 'i-mdi-loading' : 'i-mdi-refresh'"
      :ui="{ leadingIcon: retrying ? 'animate-spin' : '' }"
      :aria-disabled="retrying"
      data-xray-retry
      @click="press"
    >
      {{ t("xray.try_again") }}
    </UButton>
  </div>
</template>
