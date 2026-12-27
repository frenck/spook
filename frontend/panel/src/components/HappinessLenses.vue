<script setup lang="ts">
/**
 * The six lenses of Spook's happiness, each with its score in a ring, so 0
 * and 100 do not look alike. Selecting one opens its checks in place, below
 * the tiles: one lens at a time, so the page never turns into a wall.
 */
import type { RepairsIssue } from "@spook/shared/repairs";
import type { HappinessFoundAnswer } from "@spook/shared/websocket/happiness-list-found";
import type {
  HappinessLens,
  SpookHappiness,
} from "@spook/shared/websocket/happiness-subscribe";
import { computed, ref } from "vue";
import { useEntityStrings, useStrings } from "../composables/strings";
import {
  counted,
  LENS_ICONS,
  lensChecks,
  lensDocumentation,
  lensesOf,
  notCounting,
  type LensChecks,
} from "../happiness";
import HappinessCheckRow from "./HappinessCheckRow.vue";
import QuietSection from "./QuietSection.vue";
import ScoreRing from "./ScoreRing.vue";

const props = defineProps<{
  happiness: SpookHappiness;
  /** Spook's open issues, for what his own rules found. */
  issues: readonly RepairsIssue[];
  /** The things behind each check that can name them, by its key. */
  found: HappinessFoundAnswer["found"];
}>();

const t = useStrings();
const entity = useEntityStrings();

// The title above a group of checks in the opened lens.
const GROUP_TITLE =
  "border-t border-muted px-4 pt-3 pb-2 text-[13px] font-semibold text-highlighted sm:px-5";

const opened = ref<HappinessLens>();
// The folded groups somebody opened, in the lens that is open.
const unfolded = ref(new Set<string>());

const lensName = (lens: HappinessLens) =>
  entity(`sensor.happiness_${lens}.name`) || lens;

const tiles = computed(() =>
  lensesOf(props.happiness).map((lens) => {
    const result = props.happiness.lenses[lens];
    return {
      lens,
      name: lensName(lens),
      icon: LENS_ICONS[lens] ?? "i-mdi-ghost-outline",
      score: result.score,
      failing: result.failing.length,
      passed: result.counts.checks_passed,
      counted: counted(result.counts),
      notCounting: notCounting(result.counts),
    };
  }),
);

const toggle = (lens: HappinessLens) => {
  opened.value = opened.value === lens ? undefined : lens;
  unfolded.value = new Set();
};

const unfold = (group: string) => {
  const next = new Set(unfolded.value);
  if (!next.delete(group)) {
    next.add(group);
  }
  unfolded.value = next;
};

/**
 * The groups of an opened lens, in the order they are shown. What needs a
 * look and what makes the number less sure is open. What passes, and what
 * does not apply to this home, is folded away: in the configuration lens
 * that can be dozens of rules.
 */
const groupsOf = (checks: LensChecks) =>
  (
    [
      ["failing", checks.failing, false],
      ["left_out", checks.leftOut, false],
      ["passing", checks.passing, true],
      ["not_applying", checks.notApplying, true],
    ] as const
  )
    .filter(([, items]) => items.length > 0)
    .map(([key, items, folded]) => ({ key, items, folded }));

const detail = computed(() => {
  const lens = opened.value;
  if (!lens || !props.happiness.lenses[lens]) {
    return undefined;
  }

  return {
    lens,
    name: lensName(lens),
    description: t(`happiness.lenses.description.${lens}`),
    parts: Object.entries(props.happiness.lenses[lens].parts).map(
      ([part, score]) => ({
        part,
        name: t(`happiness.lenses.parts.${part}`) || part,
        score,
      }),
    ),
    groups: groupsOf(lensChecks(props.happiness, lens)),
  };
});
</script>

<template>
  <QuietSection :title="t('happiness.lenses.title')">
    <div
      class="grid gap-1 px-2 min-[480px]:grid-cols-2 sm:grid-cols-3 sm:px-3 2xl:grid-cols-6"
    >
      <button
        v-for="tile in tiles"
        :key="tile.lens"
        type="button"
        class="flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 text-start transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary 2xl:gap-2"
        :class="{ 'bg-elevated': opened === tile.lens }"
        :aria-expanded="opened === tile.lens"
        aria-controls="happiness-lens"
        :data-lens="tile.lens"
        @click="toggle(tile.lens)"
      >
        <!-- The ring only takes Spook's colour when the lens has something
             to look at: worth a look, not urgent, so never orange. -->
        <ScoreRing
          :score="tile.score"
          :size="48"
          class="[--score-ring-width:8]"
          :class="
            tile.failing > 0
              ? undefined
              : '[--score-ring:var(--ui-text-dimmed)]'
          "
          :data-lens-ring="tile.failing > 0 ? 'look' : 'calm'"
        >
          <span
            v-if="tile.score !== null"
            class="font-display text-[13px] font-bold text-highlighted tabular-nums"
            data-lens-score
          >
            {{ tile.score }}
          </span>
          <template v-else>
            <UIcon :name="tile.icon" class="size-4 text-dimmed" />
            <span class="sr-only" data-lens-score>
              {{ t("happiness_card.no_score") }}
            </span>
          </template>
        </ScoreRing>
        <span class="min-w-0 flex-1">
          <!-- Six in a row is narrow for a long name: there it wraps. -->
          <span
            class="block truncate text-sm font-semibold text-highlighted 2xl:wrap-break-word 2xl:hyphens-auto 2xl:whitespace-normal"
          >
            {{ tile.name }}
          </span>
          <span
            class="block text-xs"
            :class="
              tile.failing > 0 ? 'font-medium text-primary' : 'text-muted'
            "
            data-lens-meta
          >
            {{
              tile.failing > 0
                ? t("happiness_card.to_look_at", { count: tile.failing })
                : tile.counted > 0
                  ? t("happiness.lenses.passing", {
                      passed: tile.passed,
                      counted: tile.counted,
                    })
                  : t(`happiness.lenses.not_counting.${tile.notCounting}`)
            }}
          </span>
        </span>
        <UIcon
          name="i-mdi-chevron-down"
          class="size-4 shrink-0 text-muted transition-transform"
          :class="{ 'rotate-180': opened === tile.lens }"
        />
      </button>
    </div>

    <div
      v-if="detail"
      id="happiness-lens"
      class="mt-2 overflow-hidden rounded-lg border border-default bg-default shadow-xs"
      data-lens-detail
    >
      <div
        class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-4 sm:px-5"
      >
        <h3 class="text-sm font-semibold text-highlighted">
          {{ detail.name }}
        </h3>
        <a
          :href="lensDocumentation(detail.lens)"
          target="_blank"
          rel="noreferrer"
          class="ms-auto text-xs text-primary hover:underline"
        >
          {{ t("happiness.lenses.learn_more") }}
        </a>
      </div>
      <p class="px-4 pt-1 pb-3 text-[13px] text-muted sm:px-5">
        {{ detail.description }}
      </p>

      <div
        v-if="detail.parts.length"
        class="flex flex-wrap gap-2 px-4 pb-3 sm:px-5"
        data-parts
      >
        <span
          v-for="part in detail.parts"
          :key="part.part"
          class="inline-flex items-center gap-2 rounded-md border border-muted px-2.5 py-1 text-xs text-muted"
          :data-part="part.part"
        >
          {{ part.name }}
          <span class="font-semibold text-highlighted tabular-nums">
            {{ part.score ?? t("happiness_card.no_score") }}
          </span>
        </span>
      </div>

      <template v-for="group in detail.groups" :key="group.key">
        <button
          v-if="group.folded"
          type="button"
          :class="GROUP_TITLE"
          class="flex w-full items-center gap-2 text-start transition-colors hover:bg-muted hover:text-highlighted"
          :aria-expanded="unfolded.has(group.key)"
          :data-unfold="group.key"
          @click="unfold(group.key)"
        >
          {{ t(`happiness.lenses.groups.${group.key}`) }}
          <span class="tabular-nums">{{ group.items.length }}</span>
          <UIcon
            name="i-mdi-chevron-down"
            class="ms-auto size-4 transition-transform"
            :class="{ 'rotate-180': unfolded.has(group.key) }"
          />
        </button>
        <h4 v-else :class="GROUP_TITLE">
          {{ t(`happiness.lenses.groups.${group.key}`) }}
        </h4>
        <ul
          v-if="!group.folded || unfolded.has(group.key)"
          :data-group="group.key"
        >
          <HappinessCheckRow
            v-for="item in group.items"
            :key="item.key"
            :check-key="item.key"
            :check="item.check"
            :found="found[item.key]"
            :issues="issues"
            :show-way="group.key === 'failing'"
          />
        </ul>
      </template>
    </div>
  </QuietSection>
</template>
