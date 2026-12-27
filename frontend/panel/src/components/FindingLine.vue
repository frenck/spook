<script setup lang="ts">
/**
 * One finding in a group of the Findings page: what Spook found, and, when
 * the happiness by thing knows, what it found it in and why that broke.
 * How old it is stays out of sight, in its title: the group is about the
 * thing, not the clock.
 */
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import { timeAgo } from "@spook/shared/time";
import type { HappinessThingCheck } from "@spook/shared/websocket/happiness-list-things";
import { computed, useTemplateRef } from "vue";
import { useIntoViewWhenCameBack } from "../composables/came-back";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { isUrgent, issueMenu, SEVERITY_ICONS } from "../findings";
import { useHass } from "../hass";
import FindingWhy from "./FindingWhy.vue";
import FixInRepairs from "./FixInRepairs.vue";

const props = defineProps<{
  issue: RepairsIssue;
  /** The checks of the happiness by thing that filed it, when it says. */
  checks?: readonly HappinessThingCheck[];
  /** Back from X-ray: the line it was opened from. */
  cameBack?: boolean;
  /** Whether VS Code can open what it is about. */
  inVscode?: boolean;
}>();
const emit = defineEmits<{
  ignore: [];
  undo: [];
  openInVscode: [];
}>();

const hass = useHass();
const t = useStrings();
const now = useNow();

const title = computed(() => issueTitle(hass.value, props.issue));
const urgent = computed(
  () => !props.issue.ignored && isUrgent(props.issue.severity),
);
const age = computed(() =>
  timeAgo(props.issue.created, hass.value.language, now.value),
);

const menu = computed(() =>
  issueMenu(
    props.issue,
    {
      ignore: t("repairs.ignore"),
      learnMore: t("repairs.learn_more"),
      vscode: t("code_editor.vscode.label"),
    },
    () => emit("ignore"),
    props.inVscode ? () => emit("openInVscode") : undefined,
  ),
);

const row = useTemplateRef<HTMLElement>("row");
useIntoViewWhenCameBack(row, () => props.cameBack);
</script>

<template>
  <div
    ref="row"
    class="flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5 pe-4 sm:flex-nowrap sm:pe-5"
    :class="{ 'bg-primary/5': cameBack }"
    :title="age"
    data-line
    :data-came-back="cameBack || undefined"
  >
    <div class="min-w-0 flex-1 basis-48">
      <div class="flex items-start gap-1.5">
        <UIcon
          v-if="urgent"
          :name="SEVERITY_ICONS[issue.severity]"
          class="mt-0.5 size-4 shrink-0 text-error"
          aria-hidden="true"
          data-line-urgent
        />
        <span v-if="urgent" class="sr-only" data-line-severity>{{
          t(`severity.${issue.severity}`)
        }}</span>
        <span class="text-[13px] text-highlighted" data-title>
          {{ title }}
        </span>
      </div>
      <FindingWhy :checks="checks ?? []" />
      <time :datetime="issue.created" class="sr-only">{{ age }}</time>
    </div>

    <div class="flex shrink-0 items-center gap-1">
      <UButton
        v-if="issue.ignored"
        size="xs"
        variant="soft"
        color="neutral"
        data-undo
        @click="emit('undo')"
      >
        {{ t("repairs.undo") }}
      </UButton>
      <template v-else>
        <FixInRepairs
          :repair="issue"
          :label="t('repairs.fix')"
          :urgent="urgent"
        />
        <UDropdownMenu :items="menu" :content="{ align: 'end' }">
          <UButton
            size="xs"
            variant="ghost"
            color="neutral"
            icon="i-mdi-dots-horizontal"
            :aria-label="t('repairs.more')"
            :title="t('repairs.more')"
            data-line-menu
          />
        </UDropdownMenu>
      </template>
    </div>
  </div>
</template>
