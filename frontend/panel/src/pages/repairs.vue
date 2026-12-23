<script setup lang="ts">
/**
 * Findings: every open issue Spook raised. By thing, so ten findings about
 * one dashboard are one thing to put right, by room, with what each thing
 * costs Spook's happiness, or the most urgent first, as a plain list.
 * Ignore one here, or take that back. Or skip what it is about altogether,
 * on Spook's own list. Fixing one happens in Home Assistant's own dialog
 * for it, on top of this page.
 */
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import { fetchHappinessThings } from "@spook/shared/websocket/happiness-list-things";
import type { SpookSavedDocument } from "@spook/shared/websocket/editor-saved-documents";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import EmptyState from "../components/EmptyState.vue";
import FindingGroup from "../components/FindingGroup.vue";
import FindingsByRoom from "../components/FindingsByRoom.vue";
import IssueRow from "../components/IssueRow.vue";
import OnlyRuleBar from "../components/OnlyRuleBar.vue";
import OpenInVSCode from "../components/OpenInVSCode.vue";
import QuietSection from "../components/QuietSection.vue";
import SpookGhost from "../components/SpookGhost.vue";
import XrayRepairPaths from "../components/xray/XrayRepairPaths.vue";
import { useAskedWithHappiness } from "../composables/asked-with-happiness";
import { SETTLE_FOR } from "../composables/exclusions";
import { useSpookHappiness } from "../composables/happiness";
import { useSpookIssues } from "../composables/issues";
import { useSavedDocuments } from "../composables/saved-documents";
import { useStrings } from "../composables/strings";
import {
  FROM_REPAIR,
  repairKey,
  withFromView,
} from "../composables/xray-from-repair";
import { ownerName } from "../exclusions";
import {
  checksByIssue,
  FINDINGS_VIEWS,
  groupFindings,
  isUrgent,
  issuesGain,
  mayHaveDocument,
  ownerKey,
  thingsByOwner,
  VIEW,
  viewOf,
  type FindingsView,
} from "../findings";
import { useHass } from "../hass";
import type { FindingName } from "../things";

const hass = useHass();
const t = useStrings();
const toast = useToast();
const route = useRoute();
const router = useRouter();
const {
  loaded,
  ownersAsked,
  problem,
  open: allOpen,
  ignored: allIgnored,
  names,
  welcome,
  setIgnored,
  ownerOf,
  isKeptOut,
  keepOut,
  letBackIn,
} = useSpookIssues({ owners: true });

// By thing without anything in the address, by room with `?view=room`, the
// most urgent first with `?view=urgent`. Back and Forward change only the
// address: the view follows it.
const view = computed<FindingsView>({
  get: () => viewOf(route.query[VIEW]),
  set: (value) =>
    void router.push({
      query: { ...route.query, [VIEW]: value === "thing" ? undefined : value },
    }),
});
const views = computed(() =>
  FINDINGS_VIEWS.map((value) => ({
    label: t(`repairs.view.${value}`),
    value,
  })),
);

// The issues of one rule only, like after following a check of Spook's
// happiness here: `?rule=automation_unknown_entity_references`. Every issue
// ID of a rule starts with the rule's key and an underscore, the way the
// happiness model counts them too. Not by translation key: some rules word
// a finding differently, like `unknown_area_sensors_temperature`.
const onlyRule = computed(() =>
  typeof route.query.rule === "string" ? route.query.rule : undefined,
);
const ofTheRule = (issues: RepairsIssue[]) =>
  onlyRule.value
    ? issues.filter((issue) => issue.issue_id.startsWith(`${onlyRule.value}_`))
    : issues;
const open = computed(() => ofTheRule(allOpen.value));
const ignored = computed(() => ofTheRule(allIgnored.value));
const everything = computed(() =>
  view.value === "thing"
    ? "/repairs/findings"
    : `/repairs/findings?${VIEW}=${view.value}`,
);

// Back from X-ray: the row of the repair it was opened from.
const cameBackTo = computed(() =>
  typeof route.query[FROM_REPAIR] === "string"
    ? route.query[FROM_REPAIR]
    : undefined,
);
const cameBack = (issue: RepairsIssue) => cameBackTo.value === repairKey(issue);

// What each thing adds to Spook's happiness, and why a finding broke. Only
// a hint by thing: without it, the findings show all the same. By room, it
// is all there is to show.
const { happiness, problem: happinessProblem } = useSpookHappiness();
const {
  answer: thingsAnswer,
  loaded: thingsLoaded,
  problem: thingsProblem,
  refresh: refreshThings,
} = useAskedWithHappiness(fetchHappinessThings, happiness, happinessProblem);
const things = computed(() => thingsAnswer.value?.things ?? []);
const byOwner = computed(() => thingsByOwner(things.value));
const byIssue = computed(() => checksByIssue(things.value));
const checksOf = (issue: RepairsIssue) =>
  byIssue.value.get(issue.issue_id) ?? [];

// Putting one of two things right that fail the same check leaves the
// check failing, and the happiness where it was: no event comes. The issue
// that went says so, so that asks again too, once a look stops filing and
// clearing issues one by one. The first read of the issues is no change.
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let firstRead = true;
watch([allOpen, allIgnored], () => {
  if (firstRead) {
    firstRead = false;
    return;
  }
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => void refreshThings(), SETTLE_FOR);
});
onScopeDispose(() => clearTimeout(settleTimer));

// The kinds whose ID says something next to the name, like an entity ID,
// which is what people search for. A device or an integration entry goes
// by a code nobody reads.
const SHOWS_ID = new Set<string>([
  "entity",
  "area",
  "floor",
  "label",
  "dashboard",
  "blueprint",
]);

/** What a thing is called, with its ID as the detail when that helps. */
const thingName = (owner: SpookIssueOwner): FindingName => {
  // A device that is gone has no name left: it says so, with its ID.
  if (owner.kind === "device" && !(owner.thing_id in hass.value.devices)) {
    return {
      name: t("happiness.things.gone_device"),
      raw: false,
      detail: owner.thing_id,
    };
  }

  const { name, raw } = ownerName(
    owner,
    hass.value,
    names.value,
    t("repairs.www_root"),
  );
  return {
    name,
    raw,
    detail: !raw && SHOWS_ID.has(owner.kind) ? owner.thing_id : undefined,
  };
};

const grouped = (issues: RepairsIssue[]) =>
  groupFindings(issues, {
    ownerOf,
    gainOf: (owner, ofOwner) =>
      issuesGain(byOwner.value.get(ownerKey(owner)), ofOwner, happiness.value),
    nameOf: (owner) => thingName(owner).name,
    language: hass.value.language,
  });
const groups = computed(() => grouped(open.value));
const ignoredGroups = computed(() => grouped(ignored.value));

// What VS Code can open of all this, asked once for the page.
const { documentOf } = useSavedDocuments(() => [
  ...new Set(
    allOpen.value.flatMap((issue) => {
      const owner = ownerOf(issue);
      return owner && mayHaveDocument(owner) ? [owner.thing_id] : [];
    }),
  ),
]);
const savedOf = (owner: SpookIssueOwner | undefined) =>
  owner && mayHaveDocument(owner) ? documentOf(owner.thing_id) : undefined;

// What the dialog opens, and the finding to land on.
const vscode = shallowRef<{
  document: SpookSavedDocument;
  issueId?: string;
}>();
const vscodeOpen = ref(false);
const openInVSCode = (
  owner: SpookIssueOwner | undefined,
  issue?: RepairsIssue,
) => {
  const document = savedOf(owner);
  if (document) {
    vscode.value = { document, issueId: issue?.issue_id };
    vscodeOpen.value = true;
  }
};

const summary = computed(() => {
  const thingCount = groups.value.filter((group) => group.owner).length;
  return [
    t("repairs.summary.findings", { count: open.value.length }),
    ...(thingCount ? [t("repairs.summary.things", { count: thingCount })] : []),
  ].join(" · ");
});
const urgentCount = computed(
  () => open.value.filter((issue) => isUrgent(issue.severity)).length,
);

// The ignored ones wait folded away: they are what somebody chose to
// leave alone.
const showsIgnored = ref(false);

// The thing whose skip, or undo of it, is on its way. Changes to the same
// thing wait for each other in the composable.
const keeping = ref<string>();
const keepingOf = (owner: SpookIssueOwner | undefined) =>
  owner !== undefined && keeping.value === ownerKey(owner);

const failed = () =>
  toast.add({
    color: "error",
    icon: "i-mdi-alert-circle-outline",
    title: t("repairs.failed"),
  });

// Lets go of the thing, unless another one took over meanwhile.
const done = (key: string) => {
  if (keeping.value === key) {
    keeping.value = undefined;
  }
};

// From the toast, the row's own Undo stays: the two land in turn.
const backIn = async (owner: SpookIssueOwner, fromRow = false) => {
  const key = ownerKey(owner);
  if (fromRow) {
    keeping.value = key;
  }
  try {
    await letBackIn(owner);
  } catch {
    failed();
  } finally {
    done(key);
  }
};

const keep = async (owner: SpookIssueOwner | undefined) => {
  if (!owner) {
    return;
  }

  const { name } = thingName(owner);
  const key = ownerKey(owner);
  keeping.value = key;
  try {
    await keepOut(owner);
  } catch {
    failed();
    return;
  } finally {
    done(key);
  }

  // The thing goes with the next look. The toast stays a while longer,
  // with the way back.
  toast.add({
    icon: "i-mdi-ghost-off-outline",
    title: t("repairs.kept_out_toast", { name }),
    actions: [
      {
        label: t("repairs.undo"),
        color: "neutral",
        variant: "outline",
        onClick: () => void backIn(owner),
      },
    ],
  });
};

const change = async (issue: RepairsIssue, ignore: boolean) => {
  try {
    await setIgnored(issue, ignore);
  } catch {
    failed();
    return;
  }

  if (!ignore) {
    return;
  }
  toast.add({
    icon: "i-mdi-eye-off-outline",
    title: t("repairs.ignored_toast", { title: issueTitle(hass.value, issue) }),
    actions: [
      {
        label: t("repairs.undo"),
        color: "neutral",
        variant: "outline",
        onClick: () => void change(issue, false),
      },
    ],
  });
};

/**
 * Ignores every open finding of a group at once, or takes that back. One
 * that fails says so, and the Undo takes back only the ones that went.
 */
const changeAll = async (issues: RepairsIssue[], ignore: boolean) => {
  const results = await Promise.allSettled(
    issues.map((issue) => setIgnored(issue, ignore)),
  );
  const went = issues.filter(
    (_, index) => results[index]!.status === "fulfilled",
  );
  if (went.length < issues.length) {
    failed();
  }

  if (!ignore || went.length === 0) {
    return;
  }
  toast.add({
    icon: "i-mdi-eye-off-outline",
    title: t("repairs.ignored_all_toast", { count: went.length }),
    actions: [
      {
        label: t("repairs.undo"),
        color: "neutral",
        variant: "outline",
        onClick: () => void changeAll(went, false),
      },
    ],
  });
};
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

    <template v-if="loaded && ownersAsked && !problem">
      <OnlyRuleBar
        v-if="onlyRule"
        :rule="onlyRule"
        :everything="everything"
        :label="t('rule_filter.all_repairs')"
      />

      <!-- One thing big: how much there is to tidy, the ghost's face
           saying how he feels about it. The lists below are quiet. -->
      <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
        <header
          v-if="view !== 'room' && open.length > 0"
          class="flex items-center gap-4"
          data-findings-head
        >
          <SpookGhost
            :mood="urgentCount ? 'spooked' : 'uneasy'"
            :size="64"
            :light="!hass.themes.darkMode"
            data-findings-ghost
          />
          <div class="min-w-0">
            <h2
              class="font-display text-2xl leading-tight font-bold tracking-tight text-highlighted"
            >
              {{ summary }}
            </h2>
            <p class="mt-0.5 text-sm">
              <!-- Untidy is not urgent: only what needs you soon gets a
                   colour. -->
              <span
                v-if="urgentCount"
                class="font-semibold text-error"
                data-needs-you-soon
              >
                {{ t("repairs.needs_you_soon", { count: urgentCount }) }}
              </span>
              <span v-else class="text-muted">
                {{ t("overview.found.none_urgent") }}
              </span>
            </p>
          </div>
        </header>
        <UTabs
          v-model="view"
          :items="views"
          :content="false"
          size="xs"
          color="neutral"
          class="ms-auto w-full sm:w-auto"
          :aria-label="t('repairs.view.label')"
          data-view
        />
      </div>

      <FindingsByRoom
        v-if="view === 'room'"
        :things="things"
        :loaded="thingsLoaded"
        :problem="thingsProblem ?? happinessProblem"
        :happiness="happiness"
        :nothing-open="open.length === 0"
        :rule="onlyRule"
      />

      <section v-else data-findings>
        <p
          v-if="welcome && open.length > 0"
          class="px-4 pb-3 text-[13px] text-muted sm:px-5"
          data-welcome
        >
          {{ t("repairs.welcome") }}
        </p>

        <EmptyState
          v-if="open.length === 0"
          mood="asleep"
          :title="t('repairs.empty.title')"
          :text="t('repairs.empty.text')"
        />
        <div v-else class="border-y border-default">
          <XrayRepairPaths v-slot="{ pathFor }">
            <template v-if="view === 'thing'">
              <FindingGroup
                v-for="group in groups"
                :key="group.key"
                :group="group"
                :name="group.owner ? thingName(group.owner) : undefined"
                :checks-of="checksOf"
                :came-back="cameBack"
                :xray="
                  withFromView(
                    group.issues
                      .map(pathFor)
                      .find((path) => path !== undefined),
                    view,
                  )
                "
                :in-vscode="savedOf(group.owner) !== undefined"
                :kept-out="isKeptOut(group.issues[0]!)"
                :keeping="keepingOf(group.owner)"
                @ignore="change($event, true)"
                @ignore-all="changeAll(group.issues, true)"
                @keep-out="keep(group.owner)"
                @let-back-in="backIn(group.owner!, true)"
                @open-in-vscode="openInVSCode(group.owner, $event)"
              />
            </template>
            <template v-else>
              <IssueRow
                v-for="issue in open"
                :key="issue.issue_id"
                :issue="issue"
                :owner="ownerOf(issue) ? thingName(ownerOf(issue)!) : undefined"
                :kept-out="isKeptOut(issue)"
                :keeping="keepingOf(ownerOf(issue))"
                :xray="withFromView(pathFor(issue), view)"
                :came-back="cameBack(issue)"
                :in-vscode="savedOf(ownerOf(issue)) !== undefined"
                @ignore="change(issue, true)"
                @open-in-vscode="openInVSCode(ownerOf(issue), issue)"
                @keep-out="keep(ownerOf(issue))"
                @let-back-in="backIn(ownerOf(issue)!, true)"
              />
            </template>
          </XrayRepairPaths>
        </div>
      </section>

      <QuietSection
        v-if="ignored.length"
        :title="t('repairs.ignored_count', { count: ignored.length })"
        data-ignored
      >
        <template #aside>
          <UButton
            size="xs"
            variant="ghost"
            color="neutral"
            class="ms-auto"
            :trailing-icon="
              showsIgnored ? 'i-mdi-chevron-up' : 'i-mdi-chevron-down'
            "
            :aria-expanded="showsIgnored"
            data-ignored-toggle
            @click="showsIgnored = !showsIgnored"
          >
            {{ showsIgnored ? t("repairs.hide") : t("repairs.show") }}
          </UButton>
        </template>

        <template v-if="showsIgnored">
          <p class="px-4 pb-3 text-[13px] text-muted sm:px-5">
            {{ t("repairs.ignored_text") }}
          </p>
          <div class="border-y border-default">
            <template v-if="view !== 'urgent'">
              <FindingGroup
                v-for="group in ignoredGroups"
                :key="group.key"
                :group="group"
                :name="group.owner ? thingName(group.owner) : undefined"
                :checks-of="checksOf"
                :came-back="cameBack"
                ignored
                @undo="change($event, false)"
              />
            </template>
            <template v-else>
              <IssueRow
                v-for="issue in ignored"
                :key="issue.issue_id"
                :issue="issue"
                @undo="change(issue, false)"
              />
            </template>
          </div>
        </template>
      </QuietSection>
    </template>

    <OpenInVSCode
      v-model:open="vscodeOpen"
      :document="vscode?.document"
      :issue-id="vscode?.issueId"
    />
  </div>
</template>
