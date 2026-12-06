<script setup lang="ts">
/**
 * One place that uses a device: its icon, its name, and a line that says
 * its kind and how it reaches the device. An automation or a script opens
 * its own page in X-ray: what it reaches, with the way to Home Assistant's
 * editor on it. Any other kind is a link into Home Assistant where it can
 * be changed, when the answer gives one; plain text when it does not,
 * never a link that leads nowhere.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { dashboardName } from "../../browser-dashboard";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { navigateInHomeAssistant, useHass } from "../../hass";
import type { ImpactGroupKey, ImpactRow } from "../../xray-impact";
import { PLACE_ICONS, rowSentence } from "../../xray-impact-words";
import { placePath } from "../../xray-place";

const props = defineProps<{
  row: Pick<ImpactRow, "kind" | "place"> & Partial<ImpactRow>;
  group: ImpactGroupKey;
  entityName?: (entityId: string) => string;
  /** The line under its name, when the page says it its own way, like a hub. */
  line?: string;
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();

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
/** Its own page in X-ray, for an automation or a script: the lens and view kept. */
const inXray = computed(() =>
  props.row.kind === "automation" || props.row.kind === "script"
    ? { path: placePath(props.row.place.id), query: keptQuery(route.query) }
    : undefined,
);
const to = computed(() =>
  inXray.value ? undefined : (props.row.place.edit_url ?? undefined),
);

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
    :is="inXray ? 'RouterLink' : to ? 'a' : 'div'"
    v-bind="inXray ? { to: inXray } : { href: to }"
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
      v-if="inXray || to"
      name="i-mdi-chevron-right"
      class="size-4 shrink-0 text-(--xray-dimmed) group-hover:text-(--xray-text)"
      aria-hidden="true"
    />
  </component>
</template>
