<script setup lang="ts">
/**
 * Where "Show in X-ray" leads for each of the open repairs on Spook's
 * Repairs page. Asks Problems once, for the whole home, and follows it:
 * the page mounts this only while it has an open repair, so a page with
 * none asks nothing.
 */
import type { RepairsIssue } from "@spook/shared/repairs";
import { repairKey, xrayPathFor } from "../../composables/xray-from-repair";
import { useXrayProblems } from "../../composables/xray-problems";

const { problems } = useXrayProblems();

const pathFor = (issue: Pick<RepairsIssue, "domain" | "issue_id">) => {
  const key = repairKey(issue);
  const repair = problems.value?.repairs[key];
  return repair ? xrayPathFor(key, repair) : undefined;
};
</script>

<template>
  <slot v-bind="{ pathFor }" />
</template>
