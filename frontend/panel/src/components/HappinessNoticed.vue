<script setup lang="ts">
/**
 * Things Spook noticed: checks that found something worth a look, and that
 * never count in the number. Left over, unused, empty: nothing is broken.
 *
 * And, first, what is found and does not count yet: a low battery gets the
 * hours of "Counts after" before it costs a point, and is no secret until
 * then. The badges on a dashboard show it right away too.
 */
import type { RepairsIssue } from "@spook/shared/repairs";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { computed } from "vue";
import { useEntityStrings, useStrings } from "../composables/strings";
import { noticedChecks, waitingChecks } from "../happiness";
import HappinessCheckRow from "./HappinessCheckRow.vue";
import PanelCard from "./PanelCard.vue";

const props = defineProps<{
  happiness: SpookHappiness;
  /** Spook's open issues, for what his own rules found. */
  issues: readonly RepairsIssue[];
}>();

const t = useStrings();
const entity = useEntityStrings();

const noticed = computed(() => noticedChecks(props.happiness));
const waiting = computed(() => waitingChecks(props.happiness));

const lensName = (lens: string) =>
  entity(`sensor.happiness_${lens}.name`) || lens;
</script>

<template>
  <PanelCard
    v-if="noticed.length || waiting.length"
    :title="t('happiness.noticed.title')"
    icon="i-mdi-eye-outline"
    icon-class="text-dimmed"
    data-noticed
  >
    <p class="border-b border-muted px-4 py-3 text-[13px] text-muted sm:px-5">
      {{ t("happiness.noticed.text") }}
    </p>
    <ul class="divide-y divide-muted">
      <HappinessCheckRow
        v-for="item in waiting"
        :key="`waiting-${item.key}`"
        :check-key="item.key"
        :check="item.check"
        :issues="issues"
        :lens="lensName(item.check.lens)"
        waiting
        show-way
      />
      <HappinessCheckRow
        v-for="item in noticed"
        :key="item.key"
        :check-key="item.key"
        :check="item.check"
        :issues="issues"
        :lens="lensName(item.check.lens)"
        finding
        show-way
      />
    </ul>
  </PanelCard>
</template>
