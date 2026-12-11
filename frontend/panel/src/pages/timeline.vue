<script setup lang="ts">
/**
 * Timeline: Spook's happiness over time, and for every move, why. A check
 * that failed or passed, one switched off or ignored, one Spook could not
 * look at, or the way the number is worked out that changed.
 */
import {
  fetchHappinessMoves,
  type HappinessMove,
} from "@spook/shared/websocket/happiness-list-moves";
import { timeAgo, timeOptionsOf } from "@spook/shared/time";
import { computed, ref } from "vue";
import HappinessChart from "../components/HappinessChart.vue";
import PanelCard from "../components/PanelCard.vue";
import QuietSection from "../components/QuietSection.vue";
import { useSpookHappiness } from "../composables/happiness";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { useAskedWithHappiness } from "../composables/asked-with-happiness";
import { checkStrings, HAPPINESS_DOCUMENTATION } from "../happiness";
import { useHass } from "../hass";
import { deltaOf, reasonsOf, type MoveReason } from "../timeline";

/** How many moves show before the older ones are folded away. */
const FIRST_SHOWN = 20;

const hass = useHass();
const t = useStrings();
const now = useNow();
const { happiness, problem: happinessProblem } = useSpookHappiness();
const {
  answer,
  loaded,
  problem: movesProblem,
} = useAskedWithHappiness(fetchHappinessMoves, happiness, happinessProblem);
/** Every move that is kept, the oldest first. */
const moves = computed(() => answer.value?.moves ?? []);

const problem = computed(() => movesProblem.value ?? happinessProblem.value);
const showAll = ref(false);

const newestFirst = computed(() => [...moves.value].reverse());
const shown = computed(() =>
  showAll.value ? newestFirst.value : newestFirst.value.slice(0, FIRST_SHOWN),
);

const dateFormat = computed(
  () =>
    new Intl.DateTimeFormat(hass.value.language, {
      dateStyle: "medium",
      timeStyle: "short",
      ...timeOptionsOf(hass.value),
    }),
);

// A check Spook no longer has, or a newer one, still has a name: the key.
const checkName = (key: string) => {
  const check = happiness.value?.checks[key];
  const strings = check ? checkStrings(key, check) : `happiness.checks.${key}`;
  return t(`${strings}.name`) || t(`rules.${key}.name`) || key;
};

const reasonText = (reason: MoveReason) =>
  t(`happiness.timeline.reasons.${reason.reason}`, {
    check: reason.check ? checkName(reason.check) : "",
    version: reason.version ?? "",
    count: reason.count ?? "",
  }) || reason.reason;

const stateName = (state: string | null) =>
  state === null ? "" : t(`happiness.states.${state}`) || state;

// The states a check went between, when they say more than the reason.
const statesOf = (reason: MoveReason) => {
  const move = reason.move;
  if (
    !move ||
    move.from === null ||
    move.to === null ||
    move.from === move.to
  ) {
    return undefined;
  }
  return `${stateName(move.from)} → ${stateName(move.to)}`;
};

const numberText = (number: number | null) =>
  number === null ? t("happiness.timeline.no_number") : String(number);

const deltaLook = (move: HappinessMove) => {
  const delta = deltaOf(move);
  if (delta === null || delta === 0) {
    return { text: "", color: "text-muted" };
  }
  return delta > 0
    ? { text: `+${delta}`, color: "text-success" }
    : { text: String(delta), color: "text-error" };
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`happiness.problems.${problem}`)"
    />

    <PanelCard
      v-if="loaded && !problem"
      :title="t('happiness.timeline.title')"
      icon="i-mdi-chart-timeline-variant"
      data-timeline
    >
      <template #aside>
        <a
          :href="`${HAPPINESS_DOCUMENTATION}#timeline`"
          target="_blank"
          rel="noreferrer"
          class="text-[13px] text-primary hover:underline"
        >
          {{ t("happiness.timeline.learn_more") }}
        </a>
      </template>

      <p
        v-if="moves.length === 0"
        class="px-4 py-4 text-[13px] text-muted sm:px-5"
        data-timeline-empty
      >
        {{ t("happiness.timeline.empty") }}
      </p>
      <div v-else class="px-2 pt-4 pb-2 sm:px-4">
        <HappinessChart
          :moves="moves"
          :now="now"
          :language="hass.language"
          :time-options="timeOptionsOf(hass)"
          :label="t('happiness.timeline.chart')"
        />
      </div>
    </PanelCard>

    <QuietSection
      v-if="loaded && !problem && moves.length > 0"
      :title="t('happiness.timeline.moves')"
    >
      <div class="border-y border-default">
        <ol class="divide-y divide-muted">
          <li
            v-for="move in shown"
            :key="move.at"
            class="flex gap-4 px-4 py-3 sm:px-5"
            data-move
          >
            <div class="w-16 shrink-0 text-end">
              <div
                class="font-display text-lg leading-tight font-bold text-highlighted tabular-nums"
                data-move-number
              >
                {{ numberText(move.number) }}
              </div>
              <div
                v-if="deltaLook(move).text"
                class="text-xs font-medium tabular-nums"
                :class="deltaLook(move).color"
                data-move-delta
              >
                {{ deltaLook(move).text }}
              </div>
            </div>
            <div class="min-w-0 flex-1">
              <ul class="flex flex-col gap-1">
                <li
                  v-for="(reason, index) in reasonsOf(move)"
                  :key="index"
                  class="text-[13px] text-default"
                  data-reason
                >
                  {{ reasonText(reason) }}
                  <span v-if="statesOf(reason)" class="ms-1 text-xs text-muted">
                    {{ statesOf(reason) }}
                  </span>
                  <p
                    v-if="reason.version !== undefined"
                    class="mt-0.5 text-[12px] text-muted"
                    data-model-version
                  >
                    {{
                      t(`happiness.timeline.model_versions.${reason.version}`)
                    }}
                    <a
                      :href="`${HAPPINESS_DOCUMENTATION}#model-versions`"
                      target="_blank"
                      rel="noreferrer"
                      class="text-primary hover:underline"
                    >
                      {{ t("happiness.timeline.model_learn_more") }}
                    </a>
                  </p>
                </li>
              </ul>
              <time :datetime="move.at" class="mt-1 block text-xs text-muted">
                {{ timeAgo(move.at, hass.language, now) }} ·
                {{ dateFormat.format(new Date(move.at)) }}
              </time>
            </div>
          </li>
        </ol>
        <button
          v-if="moves.length > FIRST_SHOWN"
          type="button"
          class="flex w-full items-center gap-2 border-t border-muted px-4 py-3 text-[13px] text-muted transition-colors hover:bg-muted hover:text-highlighted sm:px-5"
          :aria-expanded="showAll"
          data-moves-all
          @click="showAll = !showAll"
        >
          <UIcon
            name="i-mdi-chevron-down"
            class="size-4 transition-transform"
            :class="{ 'rotate-180': showAll }"
          />
          {{
            showAll
              ? t("happiness.timeline.show_fewer")
              : t("happiness.timeline.show_all", { count: moves.length })
          }}
        </button>
      </div>
    </QuietSection>
  </div>
</template>
