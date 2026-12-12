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
import type { HappinessFoundAnswer } from "@spook/shared/websocket/happiness-list-found";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { computed } from "vue";
import { useEntityStrings, useStrings } from "../composables/strings";
import { noticedChecks, waitingChecks } from "../happiness";
import HappinessCheckRow from "./HappinessCheckRow.vue";
import QuietSection from "./QuietSection.vue";

const props = defineProps<{
  happiness: SpookHappiness;
  /** Spook's open issues, for what his own rules found. */
  issues: readonly RepairsIssue[];
  /** The things behind each check that can name them, by its key. */
  found: HappinessFoundAnswer["found"];
}>();

const t = useStrings();
const entity = useEntityStrings();

const noticed = computed(() => noticedChecks(props.happiness));
const waiting = computed(() => waitingChecks(props.happiness));

const lensName = (lens: string) =>
  entity(`sensor.happiness_${lens}.name`) || lens;
</script>

<template>
  <QuietSection
    v-if="noticed.length || waiting.length"
    :title="t('happiness.noticed.title')"
    data-noticed
  >
    <template #aside>
      <p class="text-[13px] text-muted">
        {{ t("happiness.noticed.text") }}
      </p>
    </template>
    <ul class="divide-y divide-default border-y border-default">
      <HappinessCheckRow
        v-for="item in waiting"
        :key="`waiting-${item.key}`"
        :check-key="item.key"
        :check="item.check"
        :found="found[item.key]"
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
        :found="found[item.key]"
        :issues="issues"
        :lens="lensName(item.check.lens)"
        finding
        show-way
      />
    </ul>
  </QuietSection>
</template>
