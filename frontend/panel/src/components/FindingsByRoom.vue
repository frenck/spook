<script setup lang="ts">
/**
 * Findings by room: Spook's happiness by thing. Every automation,
 * dashboard, area or other thing a check of Spook's finds something in, by
 * area: which checks hit it, what putting it right adds to the number,
 * and, where Spook knows, why a finding broke: renamed, or removed.
 *
 * The Findings page asks for the happiness by thing already, and asks
 * again when an issue goes: this only shows it.
 */
import type {
  HappinessThing,
  HappinessThingCheck,
} from "@spook/shared/websocket/happiness-list-things";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { computed, shallowRef, watch } from "vue";
import { fetchNames } from "../composables/exclusions";
import type { RulesProblem } from "../composables/rules";
import { useStrings } from "../composables/strings";
import {
  KIND_ICONS,
  NAMED_KINDS,
  ownerName,
  type ExcludedKind,
  type NamedKind,
  type Names,
} from "../exclusions";
import { checkStrings, HAPPINESS_DOCUMENTATION } from "../happiness";
import { useHass } from "../hass";
import { checkGain, groupThings, thingGain, type FindingName } from "../things";
import EmptyState from "./EmptyState.vue";
import FindingWhy from "./FindingWhy.vue";
import QuietSection from "./QuietSection.vue";

const props = defineProps<{
  /** What `spook/happiness/list_things` answered, none until it did. */
  things: readonly HappinessThing[];
  /** True once the first answer came. */
  loaded: boolean;
  /** Why there is no answer, of the happiness or of the things. */
  problem: RulesProblem | undefined;
  happiness: SpookHappiness | null;
  /** True when the other views have no open finding to show either. */
  nothingOpen: boolean;
  /** Only this check, like after following a check of the happiness here. */
  rule?: string;
}>();

const hass = useHass();
const t = useStrings();

// With one rule asked for, the things that rule hits, with that rule only.
const shown = computed(() =>
  props.rule === undefined
    ? props.things
    : props.things.flatMap((thing) => {
        const checks = thing.checks.filter(
          (check) => check.check === props.rule,
        );
        return checks.length ? [{ ...thing, checks }] : [];
      }),
);
const groups = computed(() =>
  groupThings(shown.value, hass.value, props.happiness),
);

// The names of the kinds that do not come with `hass`, like dashboards,
// asked for the kinds there are. One that fails goes by its ID.
const names = shallowRef<Names>({});
let nameAsk = 0;
watch(
  () => props.things,
  async (current) => {
    const ask = ++nameAsk;
    const kinds = NAMED_KINDS.filter((kind) =>
      current.some((thing) => thing.kind === kind),
    );
    const fetched = await Promise.all(
      kinds.map(async (kind: NamedKind) => {
        try {
          return [
            kind,
            await fetchNames(
              hass.value,
              kind,
              t("exclusions_page.default_dashboard"),
            ),
          ] as const;
        } catch {
          return [kind, undefined] as const;
        }
      }),
    );
    if (ask === nameAsk) {
      names.value = Object.fromEntries(fetched) as Names;
    }
  },
  { immediate: true },
);

// A device that is gone has no name left: it says so, with its ID under it.
const thingName = (thing: HappinessThing): FindingName =>
  thing.kind === "device" && !(thing.thing_id in hass.value.devices)
    ? {
        name: t("happiness.things.gone_device"),
        raw: false,
        detail: thing.thing_id,
      }
    : ownerName(
        { kind: thing.kind as ExcludedKind, thing_id: thing.thing_id },
        hass.value,
        names.value,
        t("repairs.www_root"),
      );

const areaName = (areaId: string | null) =>
  areaId === null
    ? t("happiness.things.no_area")
    : (hass.value.areas[areaId]?.name ?? areaId);

const kindIcon = (kind: string) =>
  KIND_ICONS[kind as ExcludedKind] ?? "i-mdi-help-circle-outline";

// A check Spook no longer has, or a newer one, still has a name: the key.
const checkName = (key: string) => {
  const check = props.happiness?.checks[key];
  const strings = check ? checkStrings(key, check) : `rules.${key}`;
  return t(`${strings}.name`) || key;
};

const gainOf = (check: HappinessThingCheck) =>
  checkGain(check, props.happiness);
</script>

<template>
  <div class="flex flex-col gap-4" data-findings-by-room>
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`happiness.problems.${problem}`)"
    />

    <template v-if="loaded && !problem">
      <!-- The nap is only for when the other views are empty too. A finding
           that costs nothing is not in here, and neither is one about no one
           thing, like the energy dashboard: that one does cost something. -->
      <template v-if="shown.length === 0">
        <EmptyState
          v-if="nothingOpen"
          mood="asleep"
          :title="t('repairs.empty.title')"
          :text="t('repairs.empty.text')"
        />
        <EmptyState
          v-else
          mood="shrug"
          :title="t('happiness.things.title')"
          :text="t('happiness.things.empty')"
          data-things-empty
        />
      </template>

      <template v-else>
        <p class="px-4 text-[13px] text-muted sm:px-5" data-things-intro>
          {{ t("happiness.things.intro") }}
          <a
            :href="`${HAPPINESS_DOCUMENTATION}#things`"
            target="_blank"
            rel="noreferrer"
            class="text-primary hover:underline"
          >
            {{ t("happiness.things.learn_more") }}
          </a>
        </p>

        <QuietSection
          v-for="group in groups"
          :key="group.areaId ?? ''"
          :title="areaName(group.areaId)"
          :data-area="group.areaId ?? ''"
        >
          <ul class="divide-y divide-muted border-y border-default">
            <li
              v-for="thing in group.things"
              :key="`${thing.kind} ${thing.thing_id}`"
              class="px-4 py-3 sm:px-5"
              data-thing
            >
              <div class="flex items-start gap-3">
                <UIcon
                  :name="kindIcon(thing.kind)"
                  class="mt-0.5 size-4.5 shrink-0 text-primary"
                />
                <div class="min-w-0 flex-1">
                  <div
                    class="text-sm font-semibold text-highlighted"
                    :class="{ 'font-mono': thingName(thing).raw }"
                    data-thing-name
                  >
                    {{ thingName(thing).name }}
                  </div>
                  <div
                    v-if="thingName(thing).detail"
                    class="font-mono text-xs break-all text-muted"
                    data-thing-detail
                  >
                    {{ thingName(thing).detail }}
                  </div>
                  <ul class="mt-1.5 flex flex-col gap-2">
                    <li
                      v-for="check in thing.checks"
                      :key="check.check"
                      data-thing-check
                    >
                      <div class="flex flex-wrap items-center gap-2">
                        <RouterLink
                          :to="{
                            path: '/repairs/findings',
                            query: { rule: check.check },
                          }"
                          class="text-[13px] text-default hover:underline"
                        >
                          {{ checkName(check.check) }}
                        </RouterLink>
                        <UBadge
                          v-if="gainOf(check) > 0"
                          color="primary"
                          variant="soft"
                          size="sm"
                          :title="t('happiness.cheer.gain_title')"
                          data-check-gain
                        >
                          {{
                            t("happiness.cheer.gain", { gain: gainOf(check) })
                          }}
                        </UBadge>
                        <span
                          v-else-if="check.things > 1"
                          class="text-xs text-muted"
                          data-check-shared
                        >
                          {{
                            t("happiness.things.shared", {
                              count: check.things - 1,
                            })
                          }}
                        </span>
                      </div>
                      <FindingWhy :checks="[check]" />
                    </li>
                  </ul>
                </div>
                <UBadge
                  v-if="thingGain(thing, happiness) > 0"
                  color="primary"
                  variant="subtle"
                  :title="t('happiness.things.gain_title')"
                  data-thing-gain
                >
                  {{
                    t("happiness.cheer.gain", {
                      gain: thingGain(thing, happiness),
                    })
                  }}
                </UBadge>
              </div>
            </li>
          </ul>
        </QuietSection>
      </template>
    </template>
  </div>
</template>
