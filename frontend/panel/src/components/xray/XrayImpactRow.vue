<script setup lang="ts">
/**
 * One place that uses a device: its icon, its name, and a line that says
 * its kind and how it reaches the device. A link into Home Assistant where
 * the place can be changed, when the answer gives one; plain text when it
 * does not, never a link that leads nowhere.
 */
import { computed } from "vue";
import { dashboardName } from "../../browser-dashboard";
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import type { ImpactGroupKey, ImpactRow } from "../../xray-impact";
import { PLACE_ICONS, rowSentence } from "../../xray-impact-words";

const props = defineProps<{
  row: Pick<ImpactRow, "kind" | "place"> & Partial<ImpactRow>;
  group: ImpactGroupKey;
  entityName?: (entityId: string) => string;
  /** The line under its name, when the page says it its own way, like a hub. */
  line?: string;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const said = computed(
  () =>
    props.line ??
    rowSentence(
      { also: [], ...props.row },
      props.group,
      props.entityName ?? ((entityId) => entityId),
      language.value,
      t,
    ),
);
// A dashboard by the name the sidebar shows: the answer may only know its
// address, like `lovelace` for the Overview.
const name = computed(() =>
  props.row.kind === "dashboard"
    ? dashboardName(
        hass.value.panels,
        hass.value.localize,
        props.row.place.id,
        props.row.place.name,
      )
    : props.row.place.name,
);
const to = computed(() => props.row.place.edit_url ?? undefined);

const open = (event: MouseEvent) => {
  if (
    !to.value ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey
  ) {
    return;
  }
  if (navigateInHomeAssistant(to.value)) {
    event.preventDefault();
  }
};
</script>

<template>
  <component
    :is="to ? 'a' : 'div'"
    :href="to"
    class="xray-impact-row group flex items-center gap-3"
    :data-off="row.place.off || undefined"
    :data-xray-impact-place="row.place.id"
    @click="open"
  >
    <span class="xray-impact-row-icon" aria-hidden="true">
      <UIcon :name="PLACE_ICONS[row.kind]" class="size-4" />
    </span>
    <span class="min-w-0 flex-1 leading-snug">
      <span
        class="block text-[13.5px] font-semibold text-(--xray-highlighted)"
        data-xray-impact-name
      >
        {{ name }}
      </span>
      <span class="block text-[12px] text-(--xray-muted)" data-xray-impact-said>
        {{ said }}
      </span>
    </span>
    <UIcon
      v-if="to"
      name="i-mdi-chevron-right"
      class="size-4 shrink-0 text-(--xray-dimmed) group-hover:text-(--xray-text)"
      aria-hidden="true"
    />
  </component>
</template>
