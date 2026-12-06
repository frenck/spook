<script setup lang="ts">
/**
 * Its power, when I could not ask what measures: says so, with the way to
 * try again. In the place of the block, so the rest of the page stays.
 *
 * Like `XrayProblem.vue`, the page's own: the button stays focusable while
 * it is busy, and a retry that failed says it again. Once the block is
 * there, the keyboard goes to the name of the thing.
 */
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { useStrings } from "../../composables/strings";
import { ENERGY_MONITOR_ICON } from "../../spook-icons";

const props = defineProps<{
  /** A retry is under way. */
  retrying: boolean;
}>();

const emit = defineEmits<{ retry: [] }>();

const t = useStrings();
const root = useTemplateRef<HTMLElement>("root");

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

const press = () => {
  if (!props.retrying) {
    emit("retry");
  }
};

onBeforeUnmount(() => {
  const element = root.value;
  if (!element?.contains(document.activeElement)) {
    return;
  }

  const page = element.closest<HTMLElement>("[data-xray-page]");
  void nextTick(() => {
    page
      ?.querySelector<HTMLElement>("[data-xray-landing]")
      ?.focus({ preventScroll: true });
  });
});
</script>

<template>
  <section
    ref="root"
    class="xray-focus-box"
    :aria-label="t('xray.focus.power.title')"
    data-xray-focus-power-problem
  >
    <h3 class="xray-focus-box-title" aria-hidden="true">
      <UIcon :name="ENERGY_MONITOR_ICON" class="size-3.5" />
      {{ t("xray.focus.power.title") }}
    </h3>
    <div class="flex flex-wrap items-center gap-3">
      <div role="status" class="min-w-0 flex-1">
        <p :key="attempts" class="text-[13px] text-(--xray-text)">
          {{ t("xray.focus.power.failed") }}
        </p>
      </div>
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        :icon="retrying ? 'i-mdi-loading' : 'i-mdi-refresh'"
        :ui="{ leadingIcon: retrying ? 'animate-spin' : '' }"
        :aria-disabled="retrying"
        data-xray-retry
        @click="press"
      >
        {{ t("xray.try_again") }}
      </UButton>
    </div>
  </section>
</template>
