<script setup lang="ts">
/** One of Spook's issues: what it is, how bad, how old, and what to do. */
import { issueTitle, type RepairsIssue } from "@spook/shared/repairs";
import { computed, onMounted, useTemplateRef, watch } from "vue";
import { useStrings } from "../composables/strings";
import type { OwnerName } from "../exclusions";
import { navigateInHomeAssistant, useHass } from "../hass";
import { XRAY_ICON } from "../spook-icons";
import { timeAgo } from "@spook/shared/time";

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
  /** Back from X-ray: the row it was opened from. */
  cameBack?: boolean;
}>();
const emit = defineEmits<{
  ignore: [];
  undo: [];
  keepOut: [];
  letBackIn: [];
}>();

const hass = useHass();
const t = useStrings();

// Home Assistant's Repairs has no address for one issue. Back from there
// comes here, rather than to Settings.
const REPAIRS_PATH = "/config/repairs?historyBack=1";

const SEVERITY = {
  critical: { icon: "i-mdi-alert-octagon-outline", color: "error" },
  error: { icon: "i-mdi-alert-circle-outline", color: "error" },
  warning: { icon: "i-mdi-alert-outline", color: "warning" },
} as const;

const severity = computed(
  () => SEVERITY[props.issue.severity] ?? SEVERITY.warning,
);
const title = computed(() => issueTitle(hass.value, props.issue));
const age = computed(() => timeAgo(props.issue.created, hass.value.language));

// The string split around where the name goes, so the name can show as the
// ID it is when it has nothing else.
const MARK = "\u0000";
const keepOutLabel = computed(() =>
  t("repairs.keep_out", { name: MARK }).split(MARK),
);

// Back from X-ray, the row comes into view, so nobody looks for it again.
// Also when the address comes back to it on a page that stayed open, like
// Back and Forward.
const row = useTemplateRef<HTMLElement>("row");
const intoView = () => {
  if (props.cameBack) {
    row.value?.scrollIntoView({ block: "center" });
  }
};
onMounted(intoView);
watch(() => props.cameBack, intoView, { flush: "post" });
// The ways into X-ray arrive after the rows, and can push this one down
// where a browser does not hold it in place. Once more when its own
// arrives, then never again: by then the row is where it stays.
const stopOnLink = watch(
  () => props.xray !== undefined,
  (arrived) => {
    if (!arrived) {
      return;
    }
    stopOnLink();
    intoView();
  },
  { flush: "post" },
);

const openRepairs = (event: MouseEvent) => {
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(REPAIRS_PATH)) {
    event.preventDefault();
  }
};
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
          : severity.color === 'error'
            ? 'bg-error/10 text-error'
            : 'bg-warning/10 text-warning'
      "
    >
      <UIcon :name="severity.icon" class="size-4.5" />
    </span>

    <div class="min-w-0 flex-1 basis-48">
      <div class="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="text-sm font-semibold text-highlighted" data-title>
          {{ title }}
        </span>
        <UBadge
          :color="issue.ignored ? 'neutral' : severity.color"
          variant="soft"
          size="sm"
        >
          {{ t(`severity.${issue.severity}`) }}
        </UBadge>
      </div>
      <div class="text-xs text-muted">
        <span v-if="issue.issue_domain">{{ issue.issue_domain }} · </span>
        <time :datetime="issue.created" :title="issue.created">{{ age }}</time>
      </div>
    </div>

    <div
      class="ms-12 flex min-w-0 shrink basis-full flex-wrap items-start gap-1.5 sm:ms-0 sm:shrink-0 sm:basis-auto"
    >
      <UButton
        v-if="issue.learn_more_url"
        :href="issue.learn_more_url"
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
        <UButton
          :href="REPAIRS_PATH"
          external
          size="xs"
          variant="soft"
          :color="severity.color"
          @click="openRepairs"
        >
          {{ t("repairs.open_in_repairs") }}
        </UButton>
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
