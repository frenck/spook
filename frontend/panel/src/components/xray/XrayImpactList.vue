<script setup lang="ts">
/**
 * What uses one device as a list: a card per group, in the order of
 * `IMPACT_GROUPS`, each place once. The List view, and the picture's form
 * on a phone: the lines need the width a phone does not have.
 */
import { useStrings } from "../../composables/strings";
import type { ImpactReading } from "../../xray-impact";
import { GROUP_ICONS } from "../../xray-impact-words";
import XrayImpactRow from "./XrayImpactRow.vue";

defineProps<{
  reading: ImpactReading;
  device: string;
  entityName: (entityId: string) => string;
}>();
const t = useStrings();
</script>

<template>
  <section
    class="flex flex-col gap-5"
    :aria-label="t('xray.uses.device.list_label', { device })"
    data-xray-impact-list
  >
    <section
      v-for="group in reading.groups"
      :key="group.key"
      :aria-label="
        t('xray.uses.device.group_count', {
          group: t(`xray.uses.device.groups.${group.key}.title`),
          count: group.rows.length,
        })
      "
      :data-xray-impact-group="group.key"
    >
      <h3
        class="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-(--xray-highlighted)"
        aria-hidden="true"
      >
        <UIcon :name="GROUP_ICONS[group.key]" class="size-3.5" />
        {{ t(`xray.uses.device.groups.${group.key}.title`) }}
        <span class="ms-auto font-normal text-(--xray-muted) tabular-nums">
          {{ group.rows.length }}
        </span>
      </h3>
      <ul
        class="overflow-hidden rounded-2xl border border-(--xray-border) bg-(--xray-panel) shadow-xs"
      >
        <li
          v-for="row in group.rows"
          :key="`${row.kind}:${row.place.id}`"
          class="border-t border-(--xray-border) px-3.5 py-3 first:border-t-0"
        >
          <XrayImpactRow
            :row="row"
            :group="group.key"
            :entity-name="entityName"
          />
        </li>
      </ul>
    </section>
  </section>
</template>
