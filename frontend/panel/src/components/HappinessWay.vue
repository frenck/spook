<script setup lang="ts">
/**
 * The way from a check to the thing behind it: Spook's own rule and its
 * issues in this panel, or the page of Home Assistant where it gets solved.
 */
import type { HappinessCheck } from "@spook/shared/websocket/happiness-subscribe";
import { computed } from "vue";
import { useStrings } from "../composables/strings";
import { wayTo } from "../happiness";
import { navigateInHomeAssistant } from "../hass";

const props = defineProps<{
  checkKey: string;
  check: HappinessCheck;
  /**
   * The way of what to do next: the first button is the button of the
   * page, big and in Spook's colour.
   */
  prominent?: boolean;
}>();

const t = useStrings();

const way = computed(() => wayTo(props.checkKey, props.check));

const openInHomeAssistant = (event: MouseEvent, path: string) => {
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(path)) {
    event.preventDefault();
  }
};
</script>

<template>
  <div
    v-if="way"
    class="flex flex-wrap items-center"
    :class="prominent ? 'gap-2' : 'mt-1.5 gap-1.5'"
    data-way
  >
    <template v-if="way.kind === 'rule'">
      <UButton
        :to="{ path: '/repairs/findings', query: { rule: way.rule } }"
        :size="prominent ? 'lg' : 'xs'"
        :color="prominent ? 'primary' : 'neutral'"
        :variant="prominent ? 'solid' : 'outline'"
        icon="i-mdi-wrench-outline"
        data-way-issues
      >
        {{ t("happiness.ways.issues") }}
      </UButton>
      <UButton
        :to="{ path: '/repairs/checks', query: { rule: way.rule } }"
        :size="prominent ? 'lg' : 'xs'"
        color="neutral"
        variant="ghost"
        icon="i-mdi-tune-variant"
        data-way-rule
      >
        {{ t("happiness.ways.rule") }}
      </UButton>
    </template>
    <UButton
      v-else
      :href="way.path"
      external
      :size="prominent ? 'lg' : 'xs'"
      :color="prominent ? 'primary' : 'neutral'"
      :variant="prominent ? 'solid' : 'outline'"
      icon="i-mdi-open-in-app"
      :data-way-page="way.page"
      @click="openInHomeAssistant($event, way.path)"
    >
      {{ t(`happiness.ways.${way.page}`) }}
    </UButton>
  </div>
</template>
