<script setup lang="ts">
/**
 * Overview: how things are, at a glance. Spook's happiness with the home,
 * what would cheer him up most, the lenses it is made of, what he noticed,
 * what Spook found in one line, when it last looked, and which Spook is
 * running. Once Spook proved itself, and only once, a quiet ask for a star.
 */
import { timeAgo } from "@spook/shared/time";
import { fetchHappinessFound } from "@spook/shared/websocket/happiness-list-found";
import { computed, ref, watch } from "vue";
import HappinessCheer from "../components/HappinessCheer.vue";
import HappinessLenses from "../components/HappinessLenses.vue";
import HappinessNoticed from "../components/HappinessNoticed.vue";
import QuietSection from "../components/QuietSection.vue";
import ScoreRing from "../components/ScoreRing.vue";
import SpookGhost from "../components/SpookGhost.vue";
import StarAsk from "../components/StarAsk.vue";
import { useAskedWithHappiness } from "../composables/asked-with-happiness";
import { useSpookHappiness } from "../composables/happiness";
import { useSpookIssues } from "../composables/issues";
import { useSpookRules } from "../composables/rules";
import { useNow } from "../composables/now";
import { useSpookInfo } from "../composables/spook-info";
import { useEntityStrings, useStrings } from "../composables/strings";
import {
  checkStrings,
  counted,
  applying,
  faceOf,
  HAPPINESS_DOCUMENTATION,
  LOOKING_FACE,
} from "../happiness";
import { useHass } from "../hass";
import { stateOf } from "../mood";
import {
  needsAttention,
  newestLook,
  notLookedYet,
  waitsForFirstLook,
} from "../rule-health";

const hass = useHass();
const t = useStrings();
const entity = useEntityStrings();
const { loaded, problem, counts, open } = useSpookIssues();
const info = useSpookInfo();
const {
  loaded: rulesLoaded,
  problem: rulesProblem,
  rules,
  asked,
  round,
  inspect,
} = useSpookRules();
const {
  happiness,
  loaded: happinessLoaded,
  problem: happinessProblem,
} = useSpookHappiness();
// Which devices and integrations are behind a check. Only a hint: when it
// cannot be read, a check leads to the page they are on. Not with the names
// from before either, as other things can be behind it by now.
const {
  answer: foundAnswer,
  problem: foundProblem,
  refresh: refreshFound,
} = useAskedWithHappiness(fetchHappinessFound, happiness, happinessProblem);
const found = computed(() =>
  foundProblem.value ? {} : (foundAnswer.value?.found ?? {}),
);
const toast = useToast();
const now = useNow();

// A new name, another area or another reason to retry changes nothing about
// the happiness, so no event says so. Asked for with the clock instead.
watch(now, () => void refreshFound());

// Only for the repairs button: the mood is the happiness's.
const state = computed(() => stateOf(counts.value));
const dark = computed(() => hass.value.themes.darkMode);
const rulesOn = computed(
  () => rules.value.filter((rule) => rule.enabled).length,
);

const rulesReady = computed(() => rulesLoaded.value && !rulesProblem.value);

// A rule a look can be asked of, or one that already looks. Without any,
// every rule is switched off, did not set up, or waits for its first look,
// and a press would ask nothing.
const canLook = computed(() =>
  rules.value.some(
    (rule) =>
      rule.state === "set_up" && (rule.looking || !waitsForFirstLook(rule)),
  ),
);

// Pressed, or a look of many rules runs: the button waits for it to end.
// Pressing again would give every rule only one more look after this one,
// so the button does not offer it.
const scanning = computed(
  () => asked.value.size > 0 || round.value !== undefined,
);
const progress = computed(() =>
  round.value
    ? { done: round.value.done.size, total: round.value.rules.size }
    : undefined,
);

// What the hero says: a number, a home where nothing counts, or still
// getting to know it, like right after a start or while Spook is away.
const hero = computed(() => {
  const current = happiness.value;
  if (!current) {
    return { kind: "looking" as const };
  }
  if (current.number === null) {
    return { kind: "no_score" as const, happiness: current };
  }
  return {
    kind: "number" as const,
    happiness: current,
    number: current.number,
  };
});

// A look shows on the ghost: he looks around while it runs.
const face = computed(() => {
  if (hero.value.kind === "looking" || scanning.value) {
    return LOOKING_FACE;
  }
  return faceOf(hero.value.happiness.mood);
});

// When the number moves, the ghost moves with it: a hop when it goes up, a
// dip when it goes down. Once, not on the first number: that is no change.
const reaction = ref<"hop" | "dip">();
watch(
  () => (hero.value.kind === "number" ? hero.value.number : undefined),
  (number, before) => {
    if (number === undefined || before === undefined || number === before) {
      return;
    }
    reaction.value = number > before ? "hop" : "dip";
  },
);

const moodName = computed(() => {
  const mood = happiness.value?.mood;
  return mood ? entity(`sensor.happiness_mood.state.${mood}`) : "";
});

const capped = computed(() => {
  const current = happiness.value;
  const cap = current?.cap;
  const check = cap ? current.checks[cap.check] : undefined;
  if (!current || !cap || !check) {
    return undefined;
  }
  return t("happiness.hero.capped", {
    total: current.total ?? "",
    number: cap.value,
    check: t(`${checkStrings(cap.check, check)}.name`) || cap.check,
  });
});

// How sure the number is: how many of the checks that apply it rests on,
// and what was left out of it. Only what there is, so a tidy home reads as
// one short line. Checks with nothing to look at are not in it: they do not
// apply, and make the number no less sure.
const confidence = computed(() => {
  const current = happiness.value;
  if (!current) {
    return [];
  }
  const counts = current.counts;
  return [
    t("happiness.confidence.based_on", {
      counted: counted(counts),
      checks: applying(counts),
    }),
    ...(
      [
        ["off", counts.checks_off],
        ["could_not_look", counts.checks_could_not_look],
        ["findings_ignored", counts.findings_ignored],
      ] as const
    )
      .filter(([, count]) => count > 0)
      .map(([key, count]) => t(`happiness.confidence.${key}`, { count })),
  ];
});

const lastLook = computed(() => {
  const newest = newestLook(rules.value);
  return newest
    ? t("rule_health.scan.last_look", {
        time: timeAgo(newest, hass.value.language, now.value),
      })
    : t("rule_health.scan.no_look_yet");
});
const notYet = computed(() => notLookedYet(rules.value));

// Right after a start there is no number yet: Spook waits until every check
// had its first look. The ring fills with those looks, so the wait is the
// ghost looking around the home, not a gap.
const firstRound = computed(() => {
  // Only once Spook said he has no number yet. Before his first word, the
  // hero looks the same, and he may well have one.
  if (
    hero.value.kind !== "looking" ||
    !happinessLoaded.value ||
    happinessProblem.value ||
    !rulesReady.value
  ) {
    return undefined;
  }

  const total = rules.value.filter((rule) => rule.state === "set_up").length;
  if (total === 0) {
    return undefined;
  }

  return { done: total - notYet.value, total };
});

const ringScore = computed(() => {
  if (hero.value.kind === "number") {
    return hero.value.number;
  }
  // Before the first look, only the track: there is nothing to fill yet.
  if (firstRound.value && firstRound.value.done > 0) {
    const { done, total } = firstRound.value;
    return Math.floor((done / total) * 100);
  }
  return null;
});

// Seen here, almost there too, so the number that ends it gets a hop.
const sawFirstRound = ref(false);
watch(
  firstRound,
  (round) => {
    if (round) {
      sawFirstRound.value = true;
    }
  },
  { immediate: true },
);
watch(
  () => hero.value.kind,
  (kind) => {
    if (kind === "number" && sawFirstRound.value) {
      sawFirstRound.value = false;
      reaction.value = "hop";
    }
  },
);
const attention = computed(
  () => rules.value.filter((rule) => needsAttention(rule)).length,
);

const lookAgain = async () => {
  try {
    await inspect();
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("rule_health.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  }
};

// What Spook found, in one line: how much there is to tidy, and how much
// of it is urgent. Most homes have no critical or error finding at all: a
// grid with a zero for each said nothing.
const urgent = computed(() => counts.value.critical + counts.value.error);
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`problems.${problem}`)"
    />

    <section
      v-if="loaded && !problem"
      class="hero relative overflow-hidden rounded-lg shadow-md"
    >
      <div
        class="relative flex flex-wrap items-center gap-x-8 gap-y-5 px-6 py-6 sm:px-8 sm:py-7"
      >
        <!-- The ghost is the hero: his face is how it goes, and the ring
             around him is the number, before a word is read. -->
        <ScoreRing
          :score="ringScore"
          :size="160"
          :data-first-round="firstRound ? '' : undefined"
        >
          <SpookGhost
            :mood="face"
            :size="104"
            :light="!dark"
            class="ghost-glow"
            :class="reaction && `ghost-${reaction}`"
            :data-reaction="reaction"
            @animationend.self="reaction = undefined"
          />
        </ScoreRing>
        <div class="min-w-60 flex-1" data-happiness>
          <!-- The sentence is the headline: it says the number once. The
               mood is on the ghost's face, and in words next to him. -->
          <template v-if="hero.kind === 'number'">
            <div
              v-if="moodName"
              class="hero-mood mb-1 font-display text-xl font-bold tracking-tight"
              data-mood-name
            >
              {{ moodName }}
            </div>
            <h2
              class="mb-2 font-display text-[28px] leading-tight font-bold tracking-tight text-highlighted sm:text-[32px]"
              :data-number="hero.number"
              data-state-title
            >
              {{ t("happiness.hero.number", { number: hero.number }) }}
            </h2>
            <p class="text-[15px]/relaxed text-muted">
              {{ t(`happiness.hero.mood.${hero.happiness.mood}`) }}
            </p>
            <!-- What holds the number down is worth knowing, not urgent:
                 no orange for it. -->
            <p v-if="capped" class="mt-2 text-[13px] text-highlighted" data-cap>
              {{ capped }}
              <a
                :href="`${HAPPINESS_DOCUMENTATION}#caps`"
                target="_blank"
                rel="noreferrer"
                class="font-semibold underline underline-offset-2"
              >
                {{ t("happiness.hero.learn_more") }}
              </a>
            </p>
          </template>
          <template v-else-if="hero.kind === 'no_score'">
            <h2
              class="mb-2 font-display text-2xl leading-tight font-bold tracking-tight text-highlighted"
              data-state-title
            >
              {{ t("happiness.hero.no_score.title") }}
            </h2>
            <p class="text-[15px]/relaxed text-muted">
              {{ t("happiness.hero.no_score.text") }}
            </p>
          </template>
          <template v-else>
            <h2
              class="mb-2 font-display text-2xl leading-tight font-bold tracking-tight text-highlighted"
              data-state-title
            >
              {{ t("happiness_card.looking") }}
            </h2>
            <p class="text-[15px]/relaxed text-muted">
              {{
                happinessProblem
                  ? t(`happiness.problems.${happinessProblem}`)
                  : firstRound && firstRound.done === firstRound.total
                    ? t("happiness.hero.almost")
                    : t("happiness.hero.looking")
              }}
            </p>
            <p
              v-if="firstRound && firstRound.done < firstRound.total"
              class="mt-2 text-[13px] font-medium text-highlighted tabular-nums"
              data-first-round-progress
            >
              {{ t("happiness.hero.first_round", firstRound) }}
            </p>
          </template>
          <div
            v-if="progress"
            class="mt-3 flex max-w-90 items-center gap-3"
            data-progress
          >
            <UProgress
              :model-value="progress.done"
              :max="progress.total"
              size="sm"
              class="flex-1"
            />
            <span class="text-xs whitespace-nowrap text-muted tabular-nums">
              {{ t("rule_health.scan.progress", progress) }}
            </span>
          </div>
          <UButton
            v-if="state !== 'clear'"
            to="/repairs/findings"
            :color="state === 'error' ? 'error' : 'neutral'"
            :variant="state === 'error' ? 'solid' : 'outline'"
            icon="i-mdi-wrench-outline"
            class="mt-4"
          >
            {{ t("overview.show_repairs") }}
          </UButton>
          <!-- How sure the number is, when Spook last looked, and which
               Spook runs: one quiet line under it all. Looking again is a
               power tool, not what this page is for. -->
          <div
            class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted"
          >
            <span v-if="confidence.length" data-confidence>
              {{ confidence.join(" · ") }}
            </span>
            <span class="flex items-center gap-1">
              <!-- Each part whole, wrapping as a whole on a phone. -->
              <span class="flex flex-wrap gap-x-1" data-last-look>
                <template v-if="rulesReady">
                  <span class="whitespace-nowrap">{{ lastLook }}</span>
                  <span
                    v-if="notYet > 0 && !firstRound"
                    class="whitespace-nowrap"
                  >
                    ·
                    {{
                      t("rule_health.scan.not_looked_yet", { count: notYet })
                    }}
                  </span>
                </template>
                <span v-else-if="rulesProblem">
                  {{ t(`rule_health.scan.problems.${rulesProblem}`) }}
                </span>
              </span>
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-mdi-refresh"
                :loading="scanning"
                loading-icon="i-mdi-loading"
                :disabled="!rulesReady || !canLook || scanning"
                :aria-label="
                  scanning
                    ? t('rule_health.scan.looking')
                    : t('rule_health.scan.look_again')
                "
                :title="
                  scanning
                    ? t('rule_health.scan.looking')
                    : t('rule_health.scan.look_again')
                "
                data-scan
                @click="lookAgain"
              />
            </span>
            <span v-if="info" class="whitespace-nowrap" data-version>
              {{ t("overview.version", { version: info.version }) }}
            </span>
          </div>
        </div>
      </div>
    </section>

    <template v-if="loaded && !problem && happiness">
      <!-- Only with a number: in a home where nothing counts, nothing
           could cheer him up either. -->
      <HappinessCheer
        v-if="happiness.number !== null"
        :happiness="happiness"
        :issues="open"
        :found="found"
      />
      <HappinessLenses :happiness="happiness" :issues="open" :found="found" />
      <HappinessNoticed :happiness="happiness" :issues="open" :found="found" />
    </template>

    <QuietSection v-if="loaded && !problem" :title="t('overview.found.title')">
      <div class="divide-y divide-default border-y border-default">
        <!-- Untidy is not urgent: only what needs you soon gets a colour. -->
        <RouterLink
          to="/repairs/findings"
          class="flex min-h-12 items-center gap-3 px-4 py-2.5 text-sm text-highlighted transition-colors hover:bg-muted sm:px-5"
          data-found
        >
          <!-- Nothing to tidy: the ghost takes a nap. -->
          <template v-if="open.length === 0">
            <SpookGhost
              mood="asleep"
              :size="32"
              :light="!dark"
              data-found-asleep
            />
            <span>{{ t("overview.found.nothing") }}</span>
          </template>
          <span v-else class="flex flex-wrap gap-x-1.5">
            <span class="whitespace-nowrap" data-found-tidy>
              {{ t("overview.found.to_tidy", { count: open.length }) }}
            </span>
            <span class="text-muted">·</span>
            <span
              v-if="urgent > 0"
              class="font-semibold whitespace-nowrap text-error"
              data-found-urgent
            >
              {{ t("overview.found.urgent", { count: urgent }) }}
            </span>
            <span v-else class="whitespace-nowrap text-muted">
              {{ t("overview.found.none_urgent") }}
            </span>
          </span>
          <UIcon name="i-mdi-chevron-right" class="ms-auto size-4 text-muted" />
        </RouterLink>
        <RouterLink
          v-if="rulesReady && attention > 0"
          :to="{ path: '/repairs/checks', query: { filter: 'attention' } }"
          class="flex min-h-12 items-center gap-2 px-4 py-2.5 text-[13px] text-warning transition-colors hover:bg-muted sm:px-5"
          data-attention
        >
          <UIcon name="i-mdi-eye-off-outline" class="size-4" />
          {{ t("rule_health.attention", { count: attention }) }}
          <UIcon name="i-mdi-chevron-right" class="ms-auto size-4" />
        </RouterLink>
        <RouterLink
          v-if="rulesReady"
          to="/repairs/checks"
          class="flex min-h-12 items-center gap-2 px-4 py-2.5 text-[13px] text-muted transition-colors hover:bg-muted hover:text-highlighted sm:px-5"
          data-rules-on
        >
          <UIcon name="i-mdi-tune-variant" class="size-4 text-primary" />
          {{ t("rules_page.summary", { on: rulesOn, total: rules.length }) }}
          <UIcon name="i-mdi-chevron-right" class="ms-auto size-4" />
        </RouterLink>
      </div>
    </QuietSection>

    <StarAsk v-if="loaded && !problem" />
  </div>
</template>
