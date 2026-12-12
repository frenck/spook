<script setup lang="ts">
/**
 * What would cheer Spook up most: every check that fails, across the
 * lenses, the one that adds the most to the number first. That one is what
 * to do next, big, with its way as the button of the page. The rest is one
 * press away, as a quiet list.
 */
import type { RepairsIssue } from "@spook/shared/repairs";
import type { HappinessFoundAnswer } from "@spook/shared/websocket/happiness-list-found";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { computed, ref } from "vue";
import { useEntityStrings, useStrings } from "../composables/strings";
import { cheerUp } from "../happiness";
import HappinessCheckRow from "./HappinessCheckRow.vue";

const props = defineProps<{
  happiness: SpookHappiness;
  /** Spook's open issues, for what his own rules found. */
  issues: readonly RepairsIssue[];
  /** The things behind each check that can name them, by its key. */
  found: HappinessFoundAnswer["found"];
}>();

const t = useStrings();
const entity = useEntityStrings();

const showAll = ref(false);

const failing = computed(() => cheerUp(props.happiness));
const lead = computed(() => failing.value[0]);
const rest = computed(() => failing.value.slice(1));

const lensName = (lens: string) =>
  entity(`sensor.happiness_${lens}.name`) || lens;
</script>

<template>
  <section
    class="overflow-hidden rounded-lg border border-default bg-default shadow-xs"
    data-cheer
  >
    <div class="px-4 py-5 sm:px-5">
      <h2 class="mb-2 font-sans text-[13px] font-semibold text-primary">
        {{ t("happiness.cheer.title") }}
      </h2>
      <p v-if="!lead" class="text-sm text-muted" data-cheer-empty>
        {{ t("happiness.cheer.empty") }}
      </p>
      <ul v-else>
        <HappinessCheckRow
          :check-key="lead.key"
          :check="lead.check"
          :found="found[lead.key]"
          :issues="issues"
          :lens="lensName(lead.check.lens)"
          finding
          show-way
          lead
        />
      </ul>
    </div>

    <template v-if="rest.length">
      <button
        type="button"
        class="flex w-full items-center gap-2 border-t border-muted px-4 py-3 text-[13px] text-muted transition-colors hover:bg-muted hover:text-highlighted sm:px-5"
        :aria-expanded="showAll"
        aria-controls="happiness-cheer-rest"
        data-cheer-all
        @click="showAll = !showAll"
      >
        {{
          showAll
            ? t("happiness.cheer.show_fewer")
            : t("happiness.cheer.show_more", { count: rest.length })
        }}
        <UIcon
          name="i-mdi-chevron-down"
          class="size-4 transition-transform"
          :class="{ 'rotate-180': showAll }"
        />
      </button>
      <ul
        v-if="showAll"
        id="happiness-cheer-rest"
        class="divide-y divide-muted border-t border-muted"
      >
        <HappinessCheckRow
          v-for="item in rest"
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
    </template>
  </section>
</template>
