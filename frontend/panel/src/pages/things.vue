<script setup lang="ts">
/**
 * Things: Spook's happiness by thing. Every automation, dashboard, area or
 * other thing a check of Spook's finds something in, by area: which checks
 * hit it, what putting it right adds to the number, and, where Spook knows,
 * why a finding broke: renamed, or removed.
 *
 * And everything else: the export of every device and entity sits on top,
 * whatever Spook's happiness says.
 */
import {
  fetchHappinessThings,
  type HappinessThing,
  type HappinessThingCheck,
  type HappinessThingFinding,
} from "@spook/shared/websocket/happiness-list-things";
import { ISSUE_REGISTRY_UPDATED } from "@spook/shared/repairs";
import { timeAgo } from "@spook/shared/time";
import { computed, onScopeDispose, shallowRef, watch } from "vue";
import InventoryExport from "../components/InventoryExport.vue";
import PanelCard from "../components/PanelCard.vue";
import { useAskedWithHappiness } from "../composables/asked-with-happiness";
import { fetchNames, SETTLE_FOR } from "../composables/exclusions";
import { useSpookHappiness } from "../composables/happiness";
import { useNow } from "../composables/now";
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
import {
  checkGain,
  findingName,
  groupThings,
  thingGain,
  type FindingName,
} from "../things";

const hass = useHass();
const t = useStrings();
const now = useNow();
const { happiness, problem: happinessProblem } = useSpookHappiness();
const {
  answer,
  loaded,
  problem: thingsProblem,
  refresh,
} = useAskedWithHappiness(fetchHappinessThings, happiness, happinessProblem);

// Putting one of two things right that fail the same check leaves the
// check failing, and the happiness where it was: no event comes. The issue
// that went says so, so that asks again too, once a look stops filing and
// clearing issues one by one.
let settleTimer: ReturnType<typeof setTimeout> | undefined;
const stopListening = hass.value.connection.subscribeEvents(() => {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => void refresh(), SETTLE_FOR);
}, ISSUE_REGISTRY_UPDATED);
onScopeDispose(() => {
  clearTimeout(settleTimer);
  stopListening
    .then((stop) => stop())
    .catch(() => {
      // Gone with the connection: nothing left to stop.
    });
});

const problem = computed(() => thingsProblem.value ?? happinessProblem.value);
const things = computed(() => answer.value?.things ?? []);
const groups = computed(() =>
  groupThings(things.value, hass.value, happiness.value),
);

// The names of the kinds that do not come with `hass`, like dashboards,
// asked for the kinds there are. One that fails goes by its ID.
const names = shallowRef<Names>({});
let nameAsk = 0;
watch(things, async (current) => {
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
});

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

const nameOf = (check: HappinessThingCheck, finding: HappinessThingFinding) =>
  findingName(
    check.check,
    finding.finding,
    hass.value,
    t("happiness.things.gone_device"),
  );

const areaName = (areaId: string | null) =>
  areaId === null
    ? t("happiness.things.no_area")
    : (hass.value.areas[areaId]?.name ?? areaId);

const kindIcon = (kind: string) =>
  KIND_ICONS[kind as ExcludedKind] ?? "i-mdi-help-circle-outline";

// A check Spook no longer has, or a newer one, still has a name: the key.
const checkName = (key: string) => {
  const check = happiness.value?.checks[key];
  const strings = check ? checkStrings(key, check) : `rules.${key}`;
  return t(`${strings}.name`) || key;
};

const gainOf = (check: HappinessThingCheck) =>
  checkGain(check, happiness.value);

const whyOf = (finding: HappinessThingFinding) => {
  if (finding.renamed_to && finding.renamed_at) {
    return t("happiness.things.renamed", {
      finding: finding.finding,
      renamed_to: finding.renamed_to,
      time: timeAgo(finding.renamed_at, hass.value.language, now.value),
    });
  }
  if (finding.removed_at) {
    return t("happiness.things.removed", {
      finding: finding.finding,
      time: timeAgo(finding.removed_at, hass.value.language, now.value),
    });
  }
  return undefined;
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

    <template v-if="loaded && !problem">
      <PanelCard
        v-if="things.length === 0"
        :title="t('happiness.things.title')"
        icon="i-mdi-home-search-outline"
        data-things-empty
      >
        <p class="px-4 py-4 text-[13px] text-muted sm:px-5">
          {{ t("happiness.things.empty") }}
        </p>
      </PanelCard>

      <template v-else>
        <p class="text-[13px] text-muted" data-things-intro>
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

        <PanelCard
          v-for="group in groups"
          :key="group.areaId ?? ''"
          :title="areaName(group.areaId)"
          :icon="
            group.areaId === null
              ? 'i-mdi-help-box-outline'
              : 'i-mdi-texture-box'
          "
          :data-area="group.areaId ?? ''"
        >
          <ul class="divide-y divide-muted">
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
                            path: '/repairs',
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
                      <ul
                        v-if="check.findings.length"
                        class="mt-1 flex flex-col gap-0.5"
                      >
                        <li
                          v-for="finding in check.findings"
                          :key="finding.finding"
                          class="text-xs break-words text-muted"
                          data-finding
                        >
                          <span
                            :class="{ 'font-mono': nameOf(check, finding).raw }"
                            data-finding-name
                            >{{ nameOf(check, finding).name }}</span
                          >
                          <span
                            v-if="nameOf(check, finding).detail"
                            class="ms-1.5 font-mono break-all"
                            data-finding-detail
                            >{{ nameOf(check, finding).detail }}</span
                          >
                          <span
                            v-if="whyOf(finding)"
                            class="ms-2 text-warning"
                            data-why
                          >
                            {{ whyOf(finding) }}
                          </span>
                        </li>
                      </ul>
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
        </PanelCard>
      </template>
    </template>

    <!-- Last: the page is about the things, the export is a side door. -->
    <InventoryExport />
  </div>
</template>
