<script setup lang="ts">
/** One of Spook's issues: what it is, how bad, how old, and what to do. */
import { referralLink } from "@spook/shared/referral";
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import { computed, useTemplateRef } from "vue";
import { useIntoViewWhenCameBack } from "../composables/came-back";
import { useStrings } from "../composables/strings";
import type { OwnerName } from "../exclusions";
import { isUrgent, SEVERITY_ICONS } from "../findings";
import { useHass } from "../hass";
import { XRAY_ICON } from "../spook-icons";
import { timeAgo } from "@spook/shared/time";
import FixInRepairs from "./FixInRepairs.vue";

const props = defineProps<{
  issue: RepairsIssue;
  /** What the issue is about, for an issue whose thing can be kept out. */
  owner?: OwnerName;
  /** Kept out from here: gone once Spook has looked again. */
  keptOut?: boolean;
  /** Keeping out, or taking that back, is on its way. */
  keeping?: boolean;
  /** Where X-ray shows it, for a repair X-ray has a page for. */
  xray?: string;
  /** Whether VS Code can open what it is about. */
  inVscode?: boolean;
  /** Back from X-ray: the row it was opened from. */
  cameBack?: boolean;
}>();
const emit = defineEmits<{
  ignore: [];
  undo: [];
  keepOut: [];
  letBackIn: [];
  openInVscode: [];
}>();

const hass = useHass();
const t = useStrings();

// Only what needs somebody soon gets a colour. A warning stays calm.
const urgent = computed(() => isUrgent(props.issue.severity));
const icon = computed(
  () => SEVERITY_ICONS[props.issue.severity] ?? SEVERITY_ICONS.warning,
);
const title = computed(() => issueTitle(hass.value, props.issue));
const age = computed(() => timeAgo(props.issue.created, hass.value.language));

// The string split around where the name goes, so the name can show as the
// ID it is when it has nothing else.
const MARK = "\u0000";
const keepOutLabel = computed(() =>
  t("repairs.keep_out", { name: MARK }).split(MARK),
);

const row = useTemplateRef<HTMLElement>("row");
useIntoViewWhenCameBack(row, () => props.cameBack);
</script>

<template>
  <div
    ref="row"
    class="flex flex-wrap gap-x-3.5 gap-y-3 border-b border-muted px-4 py-3.5 last:border-b-0 sm:flex-nowrap sm:px-5"
    :class="{ 'bg-primary/5': cameBack }"
    data-issue
    :data-came-back="cameBack || undefined"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-full"
      :class="
        issue.ignored
          ? 'bg-elevated text-dimmed'
          : urgent
            ? 'bg-error/10 text-error'
            : 'bg-elevated text-muted'
      "
    >
      <UIcon :name="icon" class="size-4.5" />
    </span>

    <div class="min-w-0 flex-1 basis-48">
      <div class="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="text-sm font-semibold text-highlighted" data-title>
          {{ title }}
        </span>
        <UBadge
          v-if="urgent"
          :color="issue.ignored ? 'neutral' : 'error'"
          variant="soft"
          size="sm"
        >
          {{ t(`severity.${issue.severity}`) }}
        </UBadge>
      </div>
      <div class="text-xs text-muted">
        <time :datetime="issue.created" :title="issue.created">{{ age }}</time>
      </div>
    </div>

    <div
      class="ms-12 flex min-w-0 shrink basis-full flex-wrap items-start gap-1.5 sm:ms-0 sm:shrink-0 sm:basis-auto"
    >
      <UButton
        v-if="issue.learn_more_url"
        :href="referralLink(issue.learn_more_url)"
        target="_blank"
        rel="noreferrer"
        external
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-mdi-book-open-variant"
        :aria-label="t('repairs.learn_more')"
        :title="t('repairs.learn_more')"
      />
      <UButton
        v-if="inVscode && !keptOut && !issue.ignored"
        size="xs"
        variant="ghost"
        color="neutral"
        icon="i-mdi-microsoft-visual-studio-code"
        :aria-label="t('code_editor.vscode.label')"
        :title="t('code_editor.vscode.label')"
        data-issue-in-vscode
        @click="emit('openInVscode')"
      />
      <template v-if="keptOut">
        <span class="me-1 self-center text-xs text-muted" data-kept-out>{{
          t("repairs.kept_out")
        }}</span>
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
      <template v-else-if="issue.ignored">
        <UButton size="xs" variant="soft" color="neutral" @click="emit('undo')">
          {{ t("repairs.undo") }}
        </UButton>
      </template>
      <template v-else>
        <FixInRepairs
          :repair="issue"
          :label="t('repairs.fix')"
          :urgent="urgent"
        />
        <UButton
          v-if="xray"
          :to="xray"
          size="xs"
          variant="ghost"
          color="neutral"
          :icon="XRAY_ICON"
          data-show-in-xray
        >
          {{ t("repairs.show_in_xray") }}
        </UButton>
        <UButton
          size="xs"
          variant="ghost"
          color="neutral"
          @click="emit('ignore')"
        >
          {{ t("repairs.ignore") }}
        </UButton>
        <UButton
          v-if="owner"
          size="xs"
          variant="ghost"
          color="neutral"
          icon="i-mdi-ghost-off-outline"
          :loading="keeping"
          loading-icon="i-mdi-loading"
          :disabled="keeping"
          :title="keepOutLabel.join(owner.name)"
          class="max-w-full sm:max-w-64"
          data-keep-this-out
          @click="emit('keepOut')"
        >
          <span class="truncate"
            >{{ keepOutLabel[0]
            }}<span :class="{ 'font-mono': owner.raw }" data-owner>{{
              owner.name
            }}</span
            >{{ keepOutLabel[1] }}</span
          >
        </UButton>
      </template>
    </div>
  </div>
</template>
