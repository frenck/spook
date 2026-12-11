<script setup lang="ts">
/**
 * A device on the walk: its icon, its name, and a line on what stands out.
 * A link to its own walk, except for the one picked: that is this page.
 *
 * Every mark has its own icon and words, never a colour alone. A screen
 * reader hears the label, with every mark in words: as the link's name,
 * or as text for the one picked.
 */
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import type { FocusStop } from "../../xray-focus";
import { deviceIconOf } from "../../xray-area-icons";
import type { Icon } from "../../spook-icons";

const props = defineProps<{
  stop: FocusStop;
  /** The line under the name, if anything stands out. */
  sub: string | undefined;
  /** What a screen reader hears for it. */
  label: string;
  /** Where it leads, nothing for the one picked. */
  to?: RouteLocationRaw;
  picked?: boolean;
  /** What it is on the way it is drawn on, over what its entities say. */
  icon?: Icon;
}>();

const icon = computed(
  () =>
    props.icon ??
    deviceIconOf({
      kind: props.stop.device.kind,
      domain: props.stop.device.domain,
      icon: props.stop.device.icon,
    }),
);
</script>

<template>
  <component
    :is="to ? 'RouterLink' : 'div'"
    :to="to"
    class="xray-node xray-focus-node"
    :data-mark="stop.mark"
    :data-picked="picked || undefined"
    :aria-label="to ? label : undefined"
    :aria-current="picked ? 'page' : undefined"
    :data-xray-stop="stop.id"
  >
    <span class="xray-node-box" aria-hidden="true">
      <UIcon :name="icon" class="size-6" />
      <span
        v-if="stop.mark === 'unreachable'"
        class="xray-badge"
        data-tone="bad"
      >
        <UIcon name="i-mdi-lan-disconnect" class="size-3" />
      </span>
      <span v-else-if="stop.mark === 'low'" class="xray-badge" data-tone="warn">
        <UIcon name="i-mdi-battery-alert-variant-outline" class="size-3" />
      </span>
    </span>
    <span class="xray-node-name" aria-hidden="true">{{ stop.name }}</span>
    <span v-if="sub" class="xray-node-sub" aria-hidden="true">{{ sub }}</span>
    <!-- A link says it as its name; the one picked says it as text. -->
    <span v-if="!to" class="sr-only">{{ label }}</span>
  </component>
</template>
