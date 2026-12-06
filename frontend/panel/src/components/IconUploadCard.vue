<script setup lang="ts">
/**
 * One file on its way to being one of your icons: the drawing as the file
 * has it, next to what Spook made of it on light and on dark, with what was
 * changed or guessed. A name, and Save.
 *
 * Spook cleans it, and cleans it again on Save: this only shows. A file
 * that cannot be an icon says why, and nothing else.
 *
 * A picture is traced first. Its card shows the picture itself, and has
 * sliders for how it is traced, also when Spook could make nothing of it.
 * Save sends the settings, and Spook traces it again with them.
 *
 * For a file in `spook/icons/` that Spook cannot use, saving puts the icon
 * in its place, after a confirmation, and Spook keeps the file next to it.
 */
import {
  cleanLocalIcon,
  type IconSource,
  type LocalIconCleaned,
} from "@spook/shared/websocket/local-icons-clean";
import { createLocalIcon } from "@spook/shared/websocket/local-icons-create";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { LOCAL_PREFIX } from "../icon-browser";
import {
  isIconName,
  nameTaken,
  partColor,
  saveProblemKey,
  type ExistingIcons,
} from "../icon-uploads";
import IconTraceControls from "./IconTraceControls.vue";

const props = defineProps<{
  source: IconSource;
  /** The file's name, as it came. */
  fileName: string;
  /** Of a picture: where the page shows it from. */
  picture?: string;
  /** What `spook/icons/` holds: icon names, and files Spook cannot use. */
  existing: ExistingIcons;
  /** Where your icons are, like `spook/icons`. */
  folder: string;
}>();
const emit = defineEmits<{
  saved: [icon: string];
  remove: [];
}>();

const hass = useHass();
const t = useStrings();
const toast = useToast();

const cleanUp = computed(() => "file" in props.source);
const isPicture = computed(() => "picture" in props.source);

const answer = shallowRef<LocalIconCleaned>();
const failed = ref(false);
const cleaning = ref(false);
// Left out until somebody flips it: then Spook decides, by the file.
const fit = ref<boolean>();
const name = ref("");
const replace = ref(false);
const saving = ref(false);
const saveProblem = ref<string>();
const confirming = ref(false);

// How a picture is traced. The threshold is Spook's pick, until moved.
const threshold = ref<number>();
const smoothing = ref(50);
const invert = ref(false);
const trace = computed(() =>
  isPicture.value
    ? {
        threshold: threshold.value,
        smoothing: smoothing.value,
        invert: invert.value,
      }
    : undefined,
);

let asked = 0;
const clean = async () => {
  const ask = ++asked;
  cleaning.value = true;
  failed.value = false;
  try {
    const found = await cleanLocalIcon(hass.value, props.source, {
      fit: fit.value,
      trace: trace.value,
    });
    if (ask !== asked) {
      return;
    }
    answer.value = found;
    if (!name.value) {
      name.value = found.name;
    }
    if (found.icon && fit.value === undefined) {
      fit.value = found.icon.fitted;
    }
    if (found.trace && threshold.value === undefined) {
      threshold.value = found.trace.threshold;
    }
  } catch {
    if (ask === asked) {
      failed.value = true;
    }
  } finally {
    if (ask === asked) {
      cleaning.value = false;
    }
  }
};
void clean();

watch(fit, (value, before) => {
  // The first answer sets it: that is no change of anybody's.
  if (before !== undefined && value !== before) {
    void clean();
  }
});

// A slider moves a lot while it is dragged: trace once it rests.
const TRACE_WAIT = 300;
let traceTimer: ReturnType<typeof setTimeout> | undefined;
const traceAgain = () => {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(() => void clean(), TRACE_WAIT);
};
watch(threshold, (value, before) => {
  // Like the fit: the first answer sets it.
  if (before !== undefined && value !== before) {
    traceAgain();
  }
});
watch([smoothing, invert], traceAgain);
onBeforeUnmount(() => clearTimeout(traceTimer));

const icon = computed(() => answer.value?.icon);
const fullName = computed(() => `${LOCAL_PREFIX}:${name.value}`);
const nameValid = computed(() => isIconName(name.value));
const taken = computed(() =>
  nameValid.value
    ? nameTaken(name.value, props.existing, props.source)
    : undefined,
);
watch(name, () => {
  replace.value = false;
  saveProblem.value = undefined;
});

const canSave = computed(
  () =>
    icon.value !== undefined &&
    nameValid.value &&
    (!taken.value || (taken.value === "replaceable" && replace.value)) &&
    !cleaning.value &&
    !saving.value,
);

const noteText = (code: string, placeholders: Record<string, string>) =>
  t(`icons_page.upload.notes.${code}`, placeholders);

// The notes that say the result is likely not what was hoped for.
const WARNING_NOTES = new Set(["busy"]);

const refusal = computed(() => {
  const refused = answer.value?.refused;
  return refused
    ? t(`icons_page.upload.refusals.${refused.code}`, refused.placeholders)
    : undefined;
});

const save = async () => {
  if (!canSave.value) {
    return;
  }
  if (cleanUp.value && !confirming.value) {
    confirming.value = true;
    return;
  }

  confirming.value = false;
  saving.value = true;
  saveProblem.value = undefined;
  try {
    const created = await createLocalIcon(hass.value, props.source, {
      name: name.value,
      fit: fit.value,
      trace: trace.value,
      replace: replace.value,
    });
    toast.add({
      color: "success",
      icon: "i-mdi-check",
      title: t("icons_page.upload.saved", { icon: created.icon }),
      description: t("icons_page.upload.saved_description"),
    });
    emit("saved", created.icon);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "not_written";
    saveProblem.value = t("icons_page.upload.save_failed", {
      reason: t(saveProblemKey(code)),
    });
  } finally {
    saving.value = false;
  }
};

const originalFile = computed(() => `${props.fileName}.original`);
</script>

<template>
  <article
    class="flex flex-col gap-4 border-b border-muted px-4 py-4 last:border-b-0 sm:px-5"
    :data-upload="fileName"
  >
    <header class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <h3 class="font-mono text-sm font-semibold break-all text-highlighted">
          {{
            cleanUp
              ? t("icons_page.upload.clean_up_title", { file: fileName })
              : fileName
          }}
        </h3>
        <p
          v-if="cleanUp"
          class="mt-0.5 text-[13px]/snug text-muted"
          data-clean-up-intro
        >
          {{
            t("icons_page.upload.clean_up_intro", {
              folder,
              original: originalFile,
            })
          }}
        </p>
      </div>
      <UButton
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-mdi-close"
        :aria-label="t('icons_page.upload.remove')"
        :title="t('icons_page.upload.remove')"
        data-remove-upload
        @click="emit('remove')"
      />
    </header>

    <p
      v-if="cleaning && !answer"
      class="text-[13px] text-muted"
      aria-live="polite"
    >
      {{ t("icons_page.upload.cleaning") }}
    </p>

    <UAlert
      v-else-if="failed"
      color="warning"
      variant="subtle"
      icon="i-mdi-alert-outline"
      :title="t('icons_page.upload.failed')"
      data-upload-failed
    />

    <template v-else-if="refusal">
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-mdi-file-cancel-outline"
        :title="t('icons_page.upload.refused')"
        :description="refusal"
        data-refused
      />
      <IconTraceControls
        v-if="isPicture && threshold !== undefined"
        v-model:threshold="threshold"
        v-model:smoothing="smoothing"
        v-model:invert="invert"
      />
    </template>

    <template v-else-if="icon">
      <div
        class="grid grid-cols-3 gap-2 sm:gap-3"
        :class="{ 'opacity-60': cleaning }"
        :aria-busy="cleaning"
      >
        <figure
          class="flex flex-col items-center gap-2 rounded-lg border border-default bg-[repeating-conic-gradient(var(--color-ink-100)_0_25%,var(--color-ink-200)_0_50%)] bg-[length:16px_16px] p-3 text-ink-950"
          data-original
        >
          <img
            v-if="picture"
            :src="picture"
            alt=""
            class="size-16 object-contain sm:size-24"
            data-original-picture
          />
          <svg
            v-else
            viewBox="0 0 24 24"
            class="size-16 sm:size-24"
            aria-hidden="true"
            focusable="false"
          >
            <path
              v-for="(part, index) in icon.original"
              :key="index"
              :d="part.path"
              :fill="partColor(part.color)"
              :fill-opacity="part.opacity"
            />
          </svg>
          <figcaption class="text-xs font-medium text-ink-700">
            {{
              picture
                ? t("icons_page.upload.original_picture")
                : t("icons_page.upload.original")
            }}
          </figcaption>
        </figure>
        <figure
          v-for="side in ['light', 'dark'] as const"
          :key="side"
          class="flex flex-col items-center gap-2 rounded-lg border border-default p-3"
          :class="
            side === 'light'
              ? 'bg-ink-50 text-ink-950'
              : 'bg-ink-950 text-white'
          "
          :data-cleaned="side"
        >
          <svg
            viewBox="0 0 24 24"
            class="size-16 fill-current sm:size-24"
            aria-hidden="true"
            focusable="false"
          >
            <!-- The 24 grid and its live area, faint, to see the padding. -->
            <rect
              x="2"
              y="2"
              width="20"
              height="20"
              rx="1"
              fill="none"
              stroke="currentColor"
              stroke-opacity="0.15"
              stroke-width="0.15"
              stroke-dasharray="0.6 0.6"
            />
            <path
              v-if="icon.secondaryPath"
              :d="icon.secondaryPath"
              opacity="0.5"
            />
            <path :d="icon.path" data-cleaned-path />
          </svg>
          <figcaption
            class="text-xs font-medium"
            :class="side === 'light' ? 'text-ink-700' : 'text-ink-200'"
          >
            {{ t(`icons_page.upload.${side}`) }}
          </figcaption>
        </figure>
      </div>

      <ul
        v-if="icon.notes.length"
        class="flex flex-col gap-1.5 text-[13px]/snug text-muted"
        data-notes
      >
        <li
          v-for="note in icon.notes"
          :key="note.code"
          class="flex gap-2"
          :class="{ 'text-warning': WARNING_NOTES.has(note.code) }"
          :data-note="note.code"
        >
          <UIcon
            :name="
              WARNING_NOTES.has(note.code)
                ? 'i-mdi-alert-outline'
                : 'i-mdi-information-outline'
            "
            class="mt-0.5 size-4 shrink-0"
            :class="
              WARNING_NOTES.has(note.code) ? 'text-warning' : 'text-dimmed'
            "
          />
          <span>{{ noteText(note.code, note.placeholders) }}</span>
        </li>
      </ul>

      <IconTraceControls
        v-if="isPicture && threshold !== undefined"
        v-model:threshold="threshold"
        v-model:smoothing="smoothing"
        v-model:invert="invert"
        :disabled="saving"
      />

      <div class="grid gap-4 sm:grid-cols-2">
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("icons_page.upload.name") }}
          </span>
          <UInput
            v-model.trim="name"
            class="font-mono"
            autocomplete="off"
            spellcheck="false"
            :color="nameValid ? undefined : 'error'"
            :highlight="!nameValid"
            :disabled="saving"
            data-name
          >
            <template #leading>
              <span class="font-mono text-sm text-dimmed"
                >{{ LOCAL_PREFIX }}:</span
              >
            </template>
          </UInput>
          <span
            class="text-[12px]"
            :class="nameValid ? 'text-muted' : 'text-error'"
          >
            {{
              nameValid
                ? t("icons_page.upload.name_help")
                : t("icons_page.upload.name_invalid")
            }}
          </span>
        </label>

        <div class="flex items-start justify-between gap-3 text-sm">
          <span>
            <span class="block font-medium text-highlighted">
              {{ t("icons_page.upload.fit") }}
            </span>
            <span class="text-[12px] text-muted">
              {{ t("icons_page.upload.fit_help") }}
            </span>
          </span>
          <USwitch
            v-model="fit"
            :aria-label="t('icons_page.upload.fit')"
            :disabled="saving"
            data-fit
          />
        </div>
      </div>

      <div
        v-if="taken"
        class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning/10 px-3 py-2 text-[13px] text-highlighted"
        data-taken
      >
        <span v-if="taken === 'old_name'">
          {{
            t("icons_page.upload.taken_old_name", {
              icon: fullName,
              current: `${LOCAL_PREFIX}:${existing.aliases[name]}`,
            })
          }}
        </span>
        <span v-else>{{
          t("icons_page.upload.taken", { icon: fullName })
        }}</span>
        <UCheckbox
          v-if="taken === 'replaceable'"
          v-model="replace"
          :label="t('icons_page.upload.replace')"
          data-replace
        />
      </div>

      <p
        v-if="saveProblem"
        class="text-[13px] text-error"
        role="alert"
        data-save-problem
      >
        {{ saveProblem }}
      </p>

      <div class="flex justify-end">
        <UButton
          icon="i-mdi-content-save-outline"
          :loading="saving"
          loading-icon="i-mdi-loading"
          :disabled="!canSave"
          data-save
          @click="save"
        >
          {{
            saving
              ? t("icons_page.upload.saving")
              : t("icons_page.upload.save", { icon: fullName })
          }}
        </UButton>
      </div>
    </template>

    <UModal
      v-model:open="confirming"
      :title="t('icons_page.upload.confirm_title', { file: fileName })"
      :description="
        t('icons_page.upload.confirm_description', {
          icon: fullName,
          original: originalFile,
        })
      "
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            data-confirm-cancel
            @click="confirming = false"
          >
            {{ t("icons_page.upload.cancel") }}
          </UButton>
          <UButton color="warning" data-confirm @click="save">
            {{ t("icons_page.upload.confirm") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </article>
</template>
