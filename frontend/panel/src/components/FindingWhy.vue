<script setup lang="ts">
/**
 * What a finding was found in, by the name a person knows it by, and,
 * where Spook knows, why it broke: renamed, or removed.
 */
import { timeAgo } from "@spook/shared/time";
import type {
  HappinessThingCheck,
  HappinessThingFinding,
} from "@spook/shared/websocket/happiness-list-things";
import { computed } from "vue";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { findingName } from "../things";

const props = defineProps<{
  /**
   * The checks of the happiness by thing whose findings to show: the ones
   * that filed an issue, or one check on a thing, by room.
   */
  checks: readonly HappinessThingCheck[];
}>();

const hass = useHass();
const t = useStrings();
const now = useNow();

const whyOf = (finding: HappinessThingFinding) => {
  if (finding.renamed_to && finding.renamed_at) {
    return t("happiness.things.renamed", {
      finding: finding.finding,
      renamed_to: finding.renamed_to,
      time: timeAgo(finding.renamed_at, hass.value.language, now.value),
    });
  }
  if (finding.removed_at) {
    return t("happiness.things.removed", {
      finding: finding.finding,
      time: timeAgo(finding.removed_at, hass.value.language, now.value),
    });
  }
  return undefined;
};

const findings = computed(() =>
  props.checks.flatMap((check) =>
    check.findings.map((finding) => ({
      key: `${check.check} ${finding.finding}`,
      name: findingName(
        check.check,
        finding.finding,
        hass.value,
        t("happiness.things.gone_device"),
      ),
      why: whyOf(finding),
    })),
  ),
);
</script>

<template>
  <ul v-if="findings.length" class="mt-1 flex flex-col gap-0.5">
    <li
      v-for="finding in findings"
      :key="finding.key"
      class="text-xs break-words text-muted"
      data-finding
    >
      <span :class="{ 'font-mono': finding.name.raw }" data-finding-name>{{
        finding.name.name
      }}</span>
      <span
        v-if="finding.name.detail"
        class="ms-1.5 font-mono break-all"
        data-finding-detail
        >{{ finding.name.detail }}</span
      >
      <span v-if="finding.why" class="ms-2 text-default" data-why>
        {{ finding.why }}
      </span>
    </li>
  </ul>
</template>
