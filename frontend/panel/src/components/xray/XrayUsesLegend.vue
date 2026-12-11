<script setup lang="ts">
/**
 * What the marks of the What uses it lens mean, with how many there are of
 * each: on the whole home, on a floor and in a room. The counts are those
 * of the page it is on.
 *
 * In a room its samples are drawn like the room's tiles, with their
 * stronger edges; on the home and a floor like the chips.
 *
 * Found nowhere is said with what it is about: what I can read. A fact,
 * never a warning. The hubs found only through what is behind them have
 * a sample of their own, only when there are any.
 */
import { useStrings } from "../../composables/strings";
import { LOTS } from "../../xray-uses";

defineProps<{
  /** How many things on the page something uses. */
  used: number;
  /** How many things on the page are found nowhere. */
  nowhere: number;
  /** Of those, the hubs found through what is behind them. */
  behind?: number;
  /** In a room: samples like its tiles. */
  room?: boolean;
}>();
const t = useStrings();
</script>

<template>
  <ul
    class="xray-float flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-2.5 max-sm:py-2 max-sm:text-xs font-medium text-(--xray-muted)"
    :aria-label="t('xray.uses.legend.label')"
    data-xray-uses-legend
  >
    <li class="flex items-center gap-2">
      <span
        class="xray-uses-chip"
        data-use="used"
        data-sample
        :data-room="room || undefined"
        aria-hidden="true"
      />
      <b class="font-semibold text-(--xray-text)">
        {{ t("xray.uses.legend.used_count", { count: used }) }}
      </b>
    </li>
    <li class="flex items-center gap-2">
      <span
        class="xray-uses-chip"
        data-use="nowhere"
        data-sample
        :data-room="room || undefined"
        aria-hidden="true"
      />
      <span>
        <b class="font-semibold text-(--xray-text)">
          {{ t("xray.uses.legend.nowhere_count", { count: nowhere }) }}
        </b>
        <span class="max-sm:hidden" data-xray-legend-text>{{
          ` ${t("xray.uses.legend.nowhere_text")}`
        }}</span>
      </span>
    </li>
    <li v-if="behind" class="flex items-center gap-2" data-xray-legend-behind>
      <span
        class="xray-uses-chip"
        data-use="behind"
        data-sample
        :data-room="room || undefined"
        aria-hidden="true"
      />
      <b class="font-semibold text-(--xray-text)">
        {{ t("xray.uses.legend.behind_count", { count: behind }) }}
      </b>
    </li>
    <!-- A rule, not a count: said as a sentence, never bold. -->
    <li class="flex items-center gap-2" data-xray-legend-rule>
      <span
        class="xray-uses-chip"
        data-use="lots"
        data-sample
        :data-room="room || undefined"
        aria-hidden="true"
      />
      <span>{{ t("xray.uses.legend.lots_rule", { count: LOTS }) }}</span>
    </li>
  </ul>
</template>
