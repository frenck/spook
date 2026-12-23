<script setup lang="ts">
/**
 * The findings about one thing on the Findings page, or about no one thing,
 * across the home. The thing first, by the name a person knows it by, with
 * what putting it right adds. One finding is one row, the thing and what
 * is wrong with it together. More wait behind their count until somebody
 * opens them.
 */
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import { timeAgo } from "@spook/shared/time";
import type { HappinessThingCheck } from "@spook/shared/websocket/happiness-list-things";
import type { DropdownMenuItem } from "@nuxt/ui";
import { computed, ref, useTemplateRef, watch } from "vue";
import { useIntoViewWhenCameBack } from "../composables/came-back";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { ENTITY_NAMES, KIND_ICONS, type ExcludedKind } from "../exclusions";
import {
  isUrgent,
  issueMenu,
  opensAtFirst,
  vscodeMenuItem,
  type FindingGroup,
} from "../findings";
import { useHass } from "../hass";
import { XRAY_ICON } from "../spook-icons";
import type { FindingName } from "../things";
import FindingLine from "./FindingLine.vue";
import FindingWhy from "./FindingWhy.vue";
import FixInRepairs from "./FixInRepairs.vue";

const props = defineProps<{
  group: FindingGroup;
  /** What the thing is called. None across the home. */
  name?: FindingName;
  /** The checks of the happiness by thing that filed an issue, if it says. */
  checksOf: (issue: RepairsIssue) => readonly HappinessThingCheck[];
  /** Back from X-ray: whether this is the issue it was opened from. */
  cameBack: (issue: RepairsIssue) => boolean;
  /** Where X-ray shows the thing, when it has a page for it. */
  xray?: string;
  /** Whether VS Code can open the thing. */
  inVscode?: boolean;
  /** Skipped from here: gone once Spook has looked again. */
  keptOut?: boolean;
  /** Skipping, or taking that back, is on its way. */
  keeping?: boolean;
  /** The ignored ones: no gain, no menu, only the way back. */
  ignored?: boolean;
}>();
const emit = defineEmits<{
  ignore: [issue: RepairsIssue];
  undo: [issue: RepairsIssue];
  ignoreAll: [];
  keepOut: [];
  letBackIn: [];
  /** With the finding to land on, or without for the thing as a whole. */
  openInVscode: [issue?: RepairsIssue];
}>();

const hass = useHass();
const t = useStrings();
const now = useNow();

const icon = computed(() =>
  props.group.owner
    ? (KIND_ICONS[props.group.owner.kind as ExcludedKind] ??
      "i-mdi-help-circle-outline")
    : "i-mdi-home-outline",
);
const title = computed(
  () => props.name ?? { name: t("repairs.across_home"), raw: false },
);
// An entity by what it is, like an automation or a script, the way the
// checks page names what it can skip. Any other entity is an entity.
const kind = computed(() => {
  const owner = props.group.owner;
  if (!owner) {
    return "";
  }

  const domain = owner.thing_id.split(".")[0];
  return owner.kind === "entity" && ENTITY_NAMES.has(domain)
    ? t(`exclusions_page.entity_names.${domain}`)
    : t(`exclusions_page.kind_names.${owner.kind}`);
});
const urgent = computed(() => !props.ignored && isUrgent(props.group.worst));

// The one finding of a thing that has only one: shown in the thing's own
// row, with its title where more findings show their count.
const only = computed(() =>
  props.group.issues.length === 1 ? props.group.issues[0] : undefined,
);
const onlyTitle = computed(() =>
  only.value ? issueTitle(hass.value, only.value) : "",
);
const onlyAge = computed(() =>
  only.value ? timeAgo(only.value.created, hass.value.language, now.value) : "",
);
const onlyCameBack = computed(
  () => only.value !== undefined && props.cameBack(only.value),
);
const row = useTemplateRef<HTMLElement>("row");
useIntoViewWhenCameBack(row, () => onlyCameBack.value);

// One finding has nothing to fold away. More start folded, unless one
// needs somebody soon or is the one the page came back to. On a page that
// stays open, a group opens too once one of its findings turns urgent, or
// Back from X-ray lands on one. Never folds by itself: what somebody
// opened or closed stays that way otherwise.
const foldable = computed(() => props.group.issues.length > 1);
const unfolded = ref(
  props.ignored
    ? props.group.issues.some(props.cameBack)
    : opensAtFirst(props.group, props.cameBack),
);
// By which finding, not whether: Back and Forward between two findings of
// the same group, folded in between, opens it again.
watch(
  () => props.group.issues.find(props.cameBack)?.issue_id,
  (cameBackTo) => {
    if (cameBackTo !== undefined) {
      unfolded.value = true;
    }
  },
);
watch(
  () => !props.ignored && isUrgent(props.group.worst),
  (nowUrgent) => {
    if (nowUrgent) {
      unfolded.value = true;
    }
  },
);
const showsLines = computed(() => foldable.value && unfolded.value);

const menu = computed(() => {
  const onlyIssue = only.value;
  const vscode = t("code_editor.vscode.label");
  const items: DropdownMenuItem[] = onlyIssue
    ? issueMenu(
        onlyIssue,
        {
          ignore: t("repairs.ignore"),
          learnMore: t("repairs.learn_more"),
          vscode,
        },
        () => emit("ignore", onlyIssue),
        props.inVscode ? () => emit("openInVscode", onlyIssue) : undefined,
      )
    : props.inVscode
      ? [vscodeMenuItem(vscode, () => emit("openInVscode"))]
      : [];
  if (props.group.owner && props.name) {
    items.push({
      label: t("repairs.keep_out", { name: props.name.name }),
      icon: "i-mdi-ghost-off-outline",
      disabled: props.keeping,
      onSelect: () => emit("keepOut"),
    });
  }
  if (props.group.issues.length > 1) {
    items.push({
      label: t("repairs.ignore_all"),
      icon: "i-mdi-eye-off-outline",
      onSelect: () => emit("ignoreAll"),
    });
  }
  return items;
});
</script>

<template>
  <div
    ref="row"
    class="border-b border-muted last:border-b-0"
    :class="{ 'bg-primary/5': onlyCameBack }"
    :title="only ? onlyAge : undefined"
    data-group
    :data-group-key="group.key"
    :data-came-back="onlyCameBack || undefined"
  >
    <div class="flex items-start gap-2 px-4 py-3 sm:px-5">
      <component
        :is="foldable ? 'button' : 'div'"
        :type="foldable ? 'button' : undefined"
        class="flex min-w-0 flex-1 items-start gap-3 text-start"
        :class="{ 'cursor-pointer': foldable }"
        :aria-expanded="foldable ? unfolded : undefined"
        :data-group-toggle="foldable || undefined"
        @click="foldable && (unfolded = !unfolded)"
      >
        <UIcon :name="icon" class="mt-0.5 size-4.5 shrink-0 text-muted" />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              class="text-sm font-semibold break-all text-highlighted"
              :class="{ 'font-mono': title.raw }"
              data-group-name
              >{{ title.name }}</span
            >
            <span
              v-if="title.detail"
              class="font-mono text-xs break-all text-muted"
              data-group-detail
              >{{ title.detail }}</span
            >
            <UBadge
              v-if="!ignored && group.gain > 0"
              color="primary"
              variant="subtle"
              size="sm"
              :title="t('happiness.things.gain_title')"
              data-group-gain
            >
              {{ t("happiness.cheer.gain", { gain: group.gain }) }}
            </UBadge>
            <UBadge
              v-if="urgent"
              color="error"
              variant="soft"
              size="sm"
              data-group-severity
            >
              {{ t(`severity.${group.worst}`) }}
            </UBadge>
          </div>
          <template v-if="only">
            <div class="text-[13px] text-default" data-title>
              {{ onlyTitle }}
            </div>
            <FindingWhy :checks="checksOf(only)" />
            <time :datetime="only.created" class="sr-only">{{ onlyAge }}</time>
          </template>
          <div v-else class="text-xs text-muted" data-group-meta>
            <template v-if="kind">{{ kind }} · </template
            >{{ t("repairs.findings_count", { count: group.issues.length }) }}
          </div>
        </div>
        <UIcon
          v-if="foldable"
          :name="unfolded ? 'i-mdi-chevron-up' : 'i-mdi-chevron-down'"
          class="mt-0.5 size-4.5 shrink-0 text-muted"
        />
      </component>

      <div v-if="ignored && only" class="flex shrink-0 items-center gap-1">
        <UButton
          size="xs"
          variant="soft"
          color="neutral"
          data-undo
          @click="emit('undo', only)"
        >
          {{ t("repairs.undo") }}
        </UButton>
      </div>
      <div v-else-if="!ignored" class="flex shrink-0 items-center gap-1">
        <template v-if="keptOut">
          <span class="me-1 hidden text-xs text-muted sm:inline" data-kept-out>
            {{ t("repairs.kept_out") }}
          </span>
          <UButton
            size="xs"
            variant="soft"
            color="neutral"
            :loading="keeping"
            loading-icon="i-mdi-loading"
            :disabled="keeping"
            data-let-back-in
            @click="emit('letBackIn')"
          >
            {{ t("repairs.undo") }}
          </UButton>
        </template>
        <template v-else>
          <UButton
            v-if="xray"
            :to="xray"
            size="xs"
            variant="ghost"
            color="neutral"
            :icon="XRAY_ICON"
            :aria-label="t('repairs.show_in_xray')"
            :title="t('repairs.show_in_xray')"
            data-show-in-xray
          />
          <FixInRepairs
            v-if="only"
            :repair="only"
            :label="t('repairs.fix')"
            :urgent="urgent"
          />
          <UDropdownMenu
            v-if="menu.length"
            :items="menu"
            :content="{ align: 'end' }"
          >
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-mdi-dots-horizontal"
              :loading="keeping"
              loading-icon="i-mdi-loading"
              :aria-label="t('repairs.more')"
              :title="t('repairs.more')"
              data-group-menu
            />
          </UDropdownMenu>
        </template>
      </div>
    </div>

    <div
      v-if="showsLines"
      class="-mt-1 pb-1.5 ps-11.5 sm:ps-12.5"
      :class="{ 'opacity-60': keptOut }"
    >
      <FindingLine
        v-for="issue in group.issues"
        :key="issue.issue_id"
        :issue="issue"
        :checks="checksOf(issue)"
        :came-back="cameBack(issue)"
        :in-vscode="inVscode"
        @ignore="emit('ignore', issue)"
        @open-in-vscode="emit('openInVscode', issue)"
        @undo="emit('undo', issue)"
      />
    </div>
  </div>
</template>
