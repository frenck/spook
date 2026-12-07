<script setup lang="ts">
/**
 * Where "Show in X-ray" leads for each of the open repairs on Spook's
 * Repairs page. Asks Problems once, for the whole home, and follows it:
 * the page mounts this only while it has an open repair, so a page with
 * none asks nothing.
 *
 * A failed read is said once, above the repairs, with Try again: the
 * repairs stay, only their way into X-ray waits.
 */
import type { RepairsIssue } from "@spook/shared/repairs";
import { useStrings } from "../../composables/strings";
import { repairKey, xrayPathFor } from "../../composables/xray-from-repair";
import { useXrayProblems } from "../../composables/xray-problems";
import XrayReadFailed from "./XrayReadFailed.vue";

const t = useStrings();
const { problems, problem, retrying, retry } = useXrayProblems();

const pathFor = (issue: Pick<RepairsIssue, "domain" | "issue_id">) => {
  const key = repairKey(issue);
  const repair = problems.value?.repairs[key];
  return repair ? xrayPathFor(key, repair) : undefined;
};
</script>

<template>
  <XrayReadFailed
    v-if="problem === 'failed'"
    class="border-b border-default px-5 py-3"
    :text="t('xray.from_repair.paths_failed')"
    :retrying="retrying"
    data-xray-paths-problem
    @retry="retry"
  />
  <slot v-bind="{ pathFor }" />
</template>
