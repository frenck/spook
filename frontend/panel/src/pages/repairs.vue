<script setup lang="ts">
/**
 * Repairs: every open issue Spook raised. Ignore one here, or take that
 * back. Or keep what it is about out of Spook's repairs altogether, on
 * Spook's own list. Fixing one happens in Home Assistant's own Repairs,
 * which this links to.
 */
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import IssueRow from "../components/IssueRow.vue";
import OnlyRuleBar from "../components/OnlyRuleBar.vue";
import PanelCard from "../components/PanelCard.vue";
import SpookGhost from "../components/SpookGhost.vue";
import XrayRepairPaths from "../components/xray/XrayRepairPaths.vue";
import { useSpookIssues } from "../composables/issues";
import { useStrings } from "../composables/strings";
import { FROM_REPAIR, repairKey } from "../composables/xray-from-repair";
import { ownerName, type OwnerName } from "../exclusions";
import { useHass } from "../hass";

const hass = useHass();
const t = useStrings();
const toast = useToast();
const route = useRoute();
const {
  loaded,
  problem,
  open: allOpen,
  ignored: allIgnored,
  names,
  setIgnored,
  ownerOf,
  isKeptOut,
  keepOut,
  letBackIn,
} = useSpookIssues({ owners: true });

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

// Back from X-ray: the row of the repair it was opened from.
const cameBackTo = computed(() =>
  typeof route.query[FROM_REPAIR] === "string"
    ? route.query[FROM_REPAIR]
    : undefined,
);
const ignored = computed(() => ofTheRule(allIgnored.value));

// The issue whose keep out, or undo of it, is on its way. Changes to the
// same thing wait for each other in the composable.
const keeping = ref<string>();

const nameOf = (issue: RepairsIssue): OwnerName | undefined => {
  const owner = ownerOf(issue);
  return owner
    ? ownerName(owner, hass.value, names.value, t("repairs.www_root"))
    : undefined;
};

const failed = () =>
  toast.add({
    color: "error",
    icon: "i-mdi-alert-circle-outline",
    title: t("repairs.failed"),
  });

// Lets go of the row, unless another one took over meanwhile.
const done = (issue?: RepairsIssue) => {
  if (issue && keeping.value === issue.issue_id) {
    keeping.value = undefined;
  }
};

const backIn = async (owner: SpookIssueOwner, issue?: RepairsIssue) => {
  if (issue) {
    keeping.value = issue.issue_id;
  }
  try {
    await letBackIn(owner);
  } catch {
    failed();
  } finally {
    done(issue);
  }
};

const keep = async (issue: RepairsIssue) => {
  const owner = ownerOf(issue);
  const name = nameOf(issue);
  if (!owner || !name) {
    return;
  }

  keeping.value = issue.issue_id;
  try {
    await keepOut(owner);
  } catch {
    failed();
    return;
  } finally {
    done(issue);
  }

  // The row goes with the next look. The toast stays a while longer, with
  // the way back.
  toast.add({
    icon: "i-mdi-ghost-off-outline",
    title: t("repairs.kept_out_toast", { name: name.name }),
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

    <template v-if="loaded && !problem">
      <OnlyRuleBar
        v-if="onlyRule"
        :rule="onlyRule"
        everything="/repairs/findings"
        :label="t('rule_filter.all_repairs')"
      />
      <PanelCard
        :title="t('repairs.title')"
        icon="i-mdi-wrench-outline"
        icon-class="text-warning"
      >
        <template #aside>
          <UBadge
            :color="open.length ? 'warning' : 'success'"
            variant="soft"
            size="sm"
          >
            {{
              open.length
                ? t("repairs.open_count", { count: open.length })
                : t("repairs.all_clear")
            }}
          </UBadge>
        </template>

        <div v-if="open.length === 0" class="px-5 py-9 text-center" data-empty>
          <SpookGhost
            mood="happy"
            :size="56"
            :light="!hass.themes.darkMode"
            class="mb-3"
          />
          <div class="mb-1 text-sm font-semibold text-highlighted">
            {{ t("repairs.empty.title") }}
          </div>
          <div class="text-[13px] text-muted">
            {{ t("repairs.empty.text") }}
          </div>
        </div>
        <XrayRepairPaths v-if="open.length > 0" v-slot="{ pathFor }">
          <IssueRow
            v-for="issue in open"
            :key="issue.issue_id"
            :issue="issue"
            :owner="nameOf(issue)"
            :kept-out="isKeptOut(issue)"
            :keeping="keeping === issue.issue_id"
            :xray="pathFor(issue)"
            :came-back="cameBackTo === repairKey(issue)"
            @ignore="change(issue, true)"
            @keep-out="keep(issue)"
            @let-back-in="backIn(ownerOf(issue)!, issue)"
          />
        </XrayRepairPaths>
      </PanelCard>

      <PanelCard
        v-if="ignored.length"
        :title="t('repairs.ignored_title')"
        icon="i-mdi-eye-off-outline"
        icon-class="text-dimmed"
        data-ignored
      >
        <p
          class="border-b border-muted px-4 py-3 text-[13px] text-muted sm:px-5"
        >
          {{ t("repairs.ignored_text") }}
        </p>
        <IssueRow
          v-for="issue in ignored"
          :key="issue.issue_id"
          :issue="issue"
          @undo="change(issue, false)"
        />
      </PanelCard>
    </template>
  </div>
</template>
