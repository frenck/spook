<script setup lang="ts">
/**
 * What would cheer Spook up most: every check that fails, across the
 * lenses, the one that adds the most to the number first. Each with the way
 * to where it gets solved. The first few show, the rest is one press away.
 */
import type { RepairsIssue } from "@spook/shared/repairs";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { computed, ref } from "vue";
import { useEntityStrings, useStrings } from "../composables/strings";
import { cheerUp } from "../happiness";
import HappinessCheckRow from "./HappinessCheckRow.vue";
import PanelCard from "./PanelCard.vue";

/** How many show before the rest is folded away. */
const FIRST_SHOWN = 3;

const props = defineProps<{
  happiness: SpookHappiness;
  /** Spook's open issues, for what his own rules found. */
  issues: readonly RepairsIssue[];
}>();

const t = useStrings();
const entity = useEntityStrings();

const showAll = ref(false);

const failing = computed(() => cheerUp(props.happiness));
const shown = computed(() =>
  showAll.value ? failing.value : failing.value.slice(0, FIRST_SHOWN),
);

const lensName = (lens: string) =>
  entity(`sensor.happiness_${lens}.name`) || lens;
</script>

<template>
  <PanelCard
    :title="t('happiness.cheer.title')"
    icon="i-mdi-party-popper"
    data-cheer
  >
    <template #aside>
      <UBadge
        :color="failing.length ? 'warning' : 'success'"
        variant="soft"
        size="sm"
      >
        {{
          failing.length
            ? t("happiness_card.to_look_at", { count: failing.length })
            : t("repairs.all_clear")
        }}
      </UBadge>
    </template>

    <p
      v-if="failing.length === 0"
      class="px-4 py-4 text-[13px] text-muted sm:px-5"
      data-cheer-empty
    >
      {{ t("happiness.cheer.empty") }}
    </p>
    <ul v-else class="divide-y divide-muted">
      <HappinessCheckRow
        v-for="item in shown"
        :key="item.key"
        :check-key="item.key"
        :check="item.check"
        :issues="issues"
        :lens="lensName(item.check.lens)"
        finding
        show-way
      />
    </ul>
    <button
      v-if="failing.length > FIRST_SHOWN"
      type="button"
      class="flex w-full items-center gap-2 border-t border-muted px-4 py-3 text-[13px] text-muted transition-colors hover:bg-muted hover:text-highlighted sm:px-5"
      :aria-expanded="showAll"
      data-cheer-all
      @click="showAll = !showAll"
    >
      <UIcon
        name="i-mdi-chevron-down"
        class="size-4 transition-transform"
        :class="{ 'rotate-180': showAll }"
      />
      {{
        showAll
          ? t("happiness.cheer.show_fewer")
          : t("happiness.cheer.show_all", { count: failing.length })
      }}
    </button>
  </PanelCard>
</template>
