<script setup lang="ts">
/**
 * What the Problems lens shows: everything, or only one kind, with how
 * many there are of each. Only what is drawn changes: nothing is asked
 * again. The chips wrap, never cut off, and the house opens under them.
 * Over the picture on a phone, the page keeps them on one row that
 * scrolls, like the lenses: two rows would leave the house no room.
 */
import type { XrayProblems } from "@spook/shared/websocket/xray-problems";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import type { LookFilter } from "../../xray-problems";

const props = defineProps<{ problems: XrayProblems }>();
const filter = defineModel<LookFilter>({ required: true });
const t = useStrings();

const chips = computed(() => {
  const { counts } = props.problems;
  return [
    { filter: "all", count: counts.devices + counts.repairs },
    { filter: "unreachable", count: counts.unreachable },
    { filter: "low", count: counts.low },
    { filter: "repairs", count: counts.repairs },
  ] as const;
});
</script>

<template>
  <div
    class="xray-segments flex-wrap"
    role="group"
    :aria-label="t('xray.look.filter.label')"
    data-xray-look-filter
  >
    <button
      v-for="chip in chips"
      :key="chip.filter"
      type="button"
      :aria-pressed="filter === chip.filter"
      :disabled="chip.count === 0 && chip.filter !== 'all'"
      :data-xray-look-filter-chip="chip.filter"
      @click="filter = chip.filter"
    >
      {{ t(`xray.look.filter.${chip.filter}`, { count: chip.count }) }}
    </button>
  </div>
</template>
