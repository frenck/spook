<script setup lang="ts">
/**
 * Compose an icon from others: start from any icon, add steps like off or
 * a badge in a corner, see it live, save it as one of your `my:` icons.
 *
 * Spook draws the preview, a moment after every change, and draws it again
 * on Save: what shows here is never what gets written. The recipe goes in
 * the file, so a composed icon opens here again, and can be changed.
 *
 * Plain, it is "Make it mine": the icon as it is, a name and keywords, and
 * Save. No steps.
 *
 * Fixed positions only, the way Material Design Icons places things.
 */
import {
  ANGLES,
  BADGES,
  COMBINE_HOW,
  composeIcon,
  CORNERS,
  MOST_STEPS,
  STEP_TYPES,
  type ComposeAnswer,
  type ComposeStep,
  type ComposeStepType,
} from "@spook/shared/websocket/local-icons-compose";
import { createLocalIcon } from "@spook/shared/websocket/local-icons-create";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { drawIcon } from "../home-assistant-icons";
import { LOCAL_PREFIX, tidyKeyword } from "../icon-browser";
import {
  composeRefusalKey,
  drawingsFor,
  isComposeRefusal,
  isFullIconName,
  newStep,
  readyRecipe,
  suggestName,
} from "../icon-composing";
import {
  isIconName,
  nameTaken,
  saveProblemKey,
  type ExistingIcons,
} from "../icon-uploads";
import { errorCode } from "../iconify";
import HomeAssistantIcon from "./HomeAssistantIcon.vue";
import IconPicker from "./IconPicker.vue";

const props = defineProps<{
  /** The icon to start from, like `mdi:bell`. */
  base?: string;
  /** The steps it starts with, for a composed icon opened again. */
  steps?: ComposeStep[];
  /** The name it starts with. Made up from the recipe when left out. */
  name?: string;
  keywords?: string[];
  /** The `my:` icon being changed: saving goes over it. */
  editing?: string;
  existing: ExistingIcons;
  /** Make it mine: the icon as it is, no steps. */
  plain?: boolean;
}>();
const emit = defineEmits<{
  saved: [icon: string];
}>();

const hass = useHass();
const t = useStrings();
const toast = useToast();

// How long a change waits before Spook draws it, in milliseconds: typing
// an icon's name asks once, not for every letter.
const PREVIEW_AFTER = 150;

// Home Assistant's own, at the same size, to see how it sits next to them.
const NEIGHBOURS = ["mdi:lightbulb", "mdi:home", "mdi:thermometer"];

const base = ref(props.base ?? "");
const steps = ref<ComposeStep[]>(structuredClone(props.steps ?? []));
const answer = shallowRef<ComposeAnswer>();
const composing = ref(false);
const failed = ref(false);

const recipe = computed(() => readyRecipe(base.value.trim(), steps.value));

// The name follows the recipe until somebody types one.
const typedName = ref(props.name);
const iconName = computed({
  get: () => typedName.value ?? (recipe.value ? suggestName(recipe.value) : ""),
  set: (value: string) => (typedName.value = value),
});
const keywords = ref<string[]>([...(props.keywords ?? [])]);
const saving = ref(false);
const saveProblem = ref<string>();

let asked = 0;
let previewTimer: ReturnType<typeof setTimeout> | undefined;
const preview = async () => {
  const wanted = recipe.value;
  const ask = ++asked;
  if (!wanted) {
    answer.value = undefined;
    composing.value = false;
    return;
  }

  composing.value = true;
  failed.value = false;
  try {
    const drawings = await drawingsFor(wanted, drawIcon);
    const found = await composeIcon(hass.value, wanted, drawings);
    if (ask === asked) {
      answer.value = found;
    }
  } catch {
    if (ask === asked) {
      answer.value = undefined;
      failed.value = true;
    }
  } finally {
    if (ask === asked) {
      composing.value = false;
    }
  }
};
watch(
  recipe,
  () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void preview(), PREVIEW_AFTER);
  },
  { deep: true, immediate: true },
);
onScopeDispose(() => clearTimeout(previewTimer));

const composed = computed(() => answer.value?.icon);
const refusal = computed(() => {
  const refused = answer.value?.refused;
  return refused
    ? t(composeRefusalKey(refused.code), refused.placeholders)
    : undefined;
});

const baseInvalid = computed(
  () => base.value.trim() !== "" && !isFullIconName(base.value.trim()),
);

// Steps.
const addItems = computed(() =>
  STEP_TYPES.map((type) => ({
    label: t(`icons_page.compose.steps.${type}`),
    onSelect: () => addStep(type),
  })),
);
const addStep = (type: ComposeStepType) => {
  if (steps.value.length < MOST_STEPS) {
    steps.value.push(newStep(type));
  }
};
const removeStep = (index: number) => steps.value.splice(index, 1);
const moveStep = (index: number, by: -1 | 1) => {
  const [step] = steps.value.splice(index, 1);
  steps.value.splice(index + by, 0, step!);
};

const badgeItems = computed(() =>
  BADGES.map((badge) => ({
    label: t(`icons_page.compose.badges.${badge}`),
    value: badge,
  })),
);
const cornerItems = computed(() =>
  CORNERS.map((corner) => ({
    label: t(`icons_page.compose.corners.${corner}`),
    value: corner,
  })),
);
const angleItems = computed(() =>
  ANGLES.map((angle) => ({
    label: t("icons_page.compose.angle", { angle }),
    value: angle,
  })),
);
const howItems = computed(() =>
  COMBINE_HOW.map((how) => ({
    label: t(`icons_page.compose.how.${how}`),
    value: how,
  })),
);

// Saving.
const fullName = computed(() => `${LOCAL_PREFIX}:${iconName.value}`);
const nameValid = computed(() => isIconName(iconName.value));
const replacing = computed(
  () => props.editing !== undefined && iconName.value === props.editing,
);
const taken = computed(() =>
  nameValid.value && !replacing.value
    ? nameTaken(iconName.value, props.existing)
    : undefined,
);
const canSave = computed(
  () =>
    recipe.value !== undefined &&
    composed.value !== undefined &&
    !composing.value &&
    nameValid.value &&
    !taken.value &&
    !saving.value,
);

const save = async () => {
  const wanted = recipe.value;
  if (!canSave.value || !wanted) {
    return;
  }

  saving.value = true;
  saveProblem.value = undefined;
  try {
    const drawings = await drawingsFor(wanted, drawIcon);
    const created = await createLocalIcon(
      hass.value,
      { recipe: wanted, drawings },
      {
        name: iconName.value,
        keywords: keywords.value,
        replace: replacing.value,
      },
    );
    toast.add({
      color: "success",
      icon: "i-mdi-check",
      title: t("icons_page.upload.saved", { icon: created.icon }),
      description: t("icons_page.upload.saved_description"),
    });
    emit("saved", created.icon);
  } catch (error) {
    const code = errorCode(error);
    saveProblem.value = t("icons_page.upload.save_failed", {
      reason: t(
        isComposeRefusal(code) ? composeRefusalKey(code) : saveProblemKey(code),
        { icon: wanted.base },
      ),
    });
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <div class="flex flex-col gap-4" data-composer>
    <div v-if="!plain" class="flex flex-col gap-1.5 text-sm">
      <span class="font-medium text-highlighted">
        {{ t("icons_page.compose.base") }}
      </span>
      <IconPicker
        v-model="base"
        :placeholder="t('icons_page.compose.base_placeholder')"
        :invalid="baseInvalid"
        data-compose-base
      />
      <span
        class="text-[12px]"
        :class="baseInvalid ? 'text-error' : 'text-muted'"
      >
        {{
          baseInvalid
            ? t("icons_page.compose.base_invalid")
            : t("icons_page.compose.base_help")
        }}
      </span>
    </div>

    <section v-if="!plain" class="flex flex-col gap-2" data-compose-steps>
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-sm font-medium text-highlighted">
          {{ t("icons_page.compose.steps_title") }}
        </h4>
        <UDropdownMenu :items="addItems" :content="{ align: 'end' }">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            icon="i-mdi-plus"
            :disabled="steps.length >= MOST_STEPS"
            data-add-step
          >
            {{ t("icons_page.compose.add_step") }}
          </UButton>
        </UDropdownMenu>
      </div>

      <p v-if="steps.length === 0" class="text-[13px] text-muted">
        {{ t("icons_page.compose.no_steps") }}
      </p>

      <ol v-else class="flex flex-col gap-2">
        <li
          v-for="(step, index) in steps"
          :key="index"
          class="flex flex-wrap items-center gap-2 rounded-md border border-default px-3 py-2"
          :data-step="step.type"
        >
          <span class="w-5 text-xs text-dimmed tabular-nums">
            {{ index + 1 }}.
          </span>
          <span class="text-sm font-medium text-highlighted">
            {{ t(`icons_page.compose.steps.${step.type}`) }}
          </span>

          <template v-if="step.type === 'badge'">
            <USelect
              v-model="step.badge"
              :items="badgeItems"
              size="sm"
              class="w-36"
              :aria-label="t('icons_page.compose.badge')"
              data-step-badge
            />
            <USelect
              v-if="step.badge !== 'alert'"
              v-model="step.corner"
              :items="cornerItems"
              size="sm"
              class="w-36"
              :aria-label="t('icons_page.compose.corner')"
              data-step-corner
            />
            <span v-else class="text-xs text-muted">
              {{ t("icons_page.compose.alert_side") }}
            </span>
          </template>

          <USelect
            v-else-if="step.type === 'rotate'"
            v-model="step.angle"
            :items="angleItems"
            size="sm"
            class="w-28"
            :aria-label="t('icons_page.compose.steps.rotate')"
            data-step-angle
          />

          <template v-else-if="step.type === 'combine'">
            <IconPicker
              v-model="step.icon"
              :placeholder="t('icons_page.compose.combine_placeholder')"
              :invalid="step.icon !== '' && !isFullIconName(step.icon)"
              class="min-w-48 flex-1"
              data-step-icon
            />
            <USelect
              v-model="step.how"
              :items="howItems"
              size="sm"
              class="w-44"
              :aria-label="t('icons_page.compose.how_label')"
              data-step-how
            />
          </template>

          <UCheckbox
            v-if="step.type === 'badge' || step.type === 'combine'"
            v-model="step.light"
            :label="t('icons_page.compose.on_light_layer')"
            data-step-light
          />

          <div class="ms-auto flex items-center gap-0.5">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-mdi-arrow-up"
              :disabled="index === 0"
              :aria-label="t('icons_page.compose.move_up')"
              :title="t('icons_page.compose.move_up')"
              @click="moveStep(index, -1)"
            />
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-mdi-arrow-down"
              :disabled="index === steps.length - 1"
              :aria-label="t('icons_page.compose.move_down')"
              :title="t('icons_page.compose.move_down')"
              @click="moveStep(index, 1)"
            />
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-mdi-close"
              :aria-label="t('icons_page.compose.remove_step')"
              :title="t('icons_page.compose.remove_step')"
              data-remove-step
              @click="removeStep(index)"
            />
          </div>
        </li>
      </ol>
    </section>

    <p
      v-if="!recipe"
      class="rounded-lg border border-dashed border-default px-4 py-6 text-center text-[13px] text-muted"
      data-compose-empty
    >
      {{ t("icons_page.compose.start") }}
    </p>

    <UAlert
      v-else-if="failed"
      color="warning"
      variant="subtle"
      icon="i-mdi-alert-outline"
      :title="t('icons_page.compose.failed')"
      data-compose-failed
    />

    <UAlert
      v-else-if="refusal"
      color="warning"
      variant="subtle"
      icon="i-mdi-shape-outline"
      :title="t('icons_page.compose.refused')"
      :description="refusal"
      data-refused
    />

    <template v-else-if="composed">
      <div
        class="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3"
        :class="{ 'opacity-60': composing }"
        :aria-busy="composing"
        data-compose-preview
      >
        <figure
          v-for="side in ['light', 'dark'] as const"
          :key="side"
          class="flex flex-col items-center gap-2 rounded-lg border border-default p-3"
          :class="
            side === 'light'
              ? 'bg-ink-50 text-ink-950'
              : 'bg-ink-950 text-white'
          "
          :data-composed="side"
        >
          <svg
            viewBox="0 0 24 24"
            class="size-16 fill-current sm:size-24"
            aria-hidden="true"
            focusable="false"
          >
            <path
              v-if="composed.secondaryPath"
              :d="composed.secondaryPath"
              opacity="0.5"
            />
            <path :d="composed.path" />
          </svg>
          <div class="flex items-end gap-2">
            <svg
              v-for="size in ['size-6', 'size-12']"
              :key="size"
              viewBox="0 0 24 24"
              class="fill-current"
              :class="size"
              aria-hidden="true"
              focusable="false"
            >
              <path
                v-if="composed.secondaryPath"
                :d="composed.secondaryPath"
                opacity="0.5"
              />
              <path :d="composed.path" />
            </svg>
          </div>
          <figcaption
            class="text-xs font-medium"
            :class="side === 'light' ? 'text-ink-700' : 'text-ink-200'"
          >
            {{ t(`icons_page.upload.${side}`) }}
          </figcaption>
        </figure>
        <figure
          class="col-span-2 flex flex-col items-center justify-center gap-3 rounded-lg border border-default bg-default p-3 text-highlighted sm:col-span-1"
          data-neighbours
        >
          <div class="flex items-center gap-3">
            <svg
              viewBox="0 0 24 24"
              class="size-6 fill-current"
              aria-hidden="true"
              focusable="false"
            >
              <path
                v-if="composed.secondaryPath"
                :d="composed.secondaryPath"
                opacity="0.5"
              />
              <path :d="composed.path" />
            </svg>
            <HomeAssistantIcon
              v-for="neighbour in NEIGHBOURS"
              :key="neighbour"
              :icon="neighbour"
              class="size-6 text-muted"
            />
          </div>
          <figcaption class="text-center text-xs font-medium text-muted">
            {{ t("icons_page.iconify.neighbours") }}
          </figcaption>
        </figure>
      </div>

      <ul
        v-if="composed.notes.length"
        class="flex flex-col gap-1.5 text-[13px]/snug text-muted"
        data-notes
      >
        <li
          v-for="note in composed.notes"
          :key="note.code + JSON.stringify(note.placeholders)"
          class="flex gap-2"
          :data-note="note.code"
        >
          <UIcon
            name="i-mdi-information-outline"
            class="mt-0.5 size-4 shrink-0 text-dimmed"
          />
          <span>{{
            t(`icons_page.compose.notes.${note.code}`, note.placeholders)
          }}</span>
        </li>
      </ul>
    </template>

    <p v-else-if="composing" class="text-[13px] text-muted">
      {{ t("icons_page.compose.composing") }}
    </p>

    <div class="grid gap-4 sm:grid-cols-2">
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium text-highlighted">
          {{ t("icons_page.upload.name") }}
        </span>
        <UInput
          v-model.trim="iconName"
          class="font-mono"
          autocomplete="off"
          spellcheck="false"
          :color="!iconName || (nameValid && !taken) ? undefined : 'error'"
          :highlight="!!iconName && (!nameValid || !!taken)"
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
          :class="
            !iconName || (nameValid && !taken) ? 'text-muted' : 'text-error'
          "
          data-name-help
        >
          {{
            iconName && !nameValid
              ? t("icons_page.upload.name_invalid")
              : taken
                ? t("icons_page.iconify.taken", { icon: fullName })
                : replacing
                  ? t("icons_page.compose.replacing", { icon: fullName })
                  : t("icons_page.upload.name_help")
          }}
        </span>
      </label>

      <div class="flex flex-col gap-1.5 text-sm">
        <label
          :for="plain ? 'mine-keywords' : 'compose-keywords'"
          class="font-medium text-highlighted"
        >
          {{ t("icons_page.detail.keywords") }}
        </label>
        <UInputTags
          :id="plain ? 'mine-keywords' : 'compose-keywords'"
          v-model="keywords"
          :placeholder="t('icons_page.mine.keywords_placeholder')"
          :convert-value="tidyKeyword"
          delimiter=","
          add-on-paste
          add-on-blur
          :disabled="saving"
          class="w-full"
          data-keywords-input
        />
        <span class="text-[12px] text-muted">
          {{ t("icons_page.iconify.keywords_help") }}
        </span>
      </div>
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
  </div>
</template>
