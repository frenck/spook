<script setup lang="ts">
/**
 * One icon of Iconify, picked: what Spook made of it, on light and dark
 * and small next to Home Assistant's own, with what was changed. Where it
 * comes from and its licence, a name, keywords, and Save.
 *
 * Spook fetches and cleans it again on Save: this only shows.
 */
import {
  fetchIconifyIcon,
  type IconifyIcon,
} from "@spook/shared/websocket/iconify-icon";
import { createLocalIcon } from "@spook/shared/websocket/local-icons-create";
import { computed, ref, shallowRef } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { LOCAL_PREFIX, tidyKeyword } from "../icon-browser";
import {
  isIconName,
  nameTaken,
  saveProblemKey,
  type ExistingIcons,
} from "../icon-uploads";
import { errorCode, refusalKey } from "../iconify";
import HomeAssistantIcon from "./HomeAssistantIcon.vue";

const props = defineProps<{
  /** Like `lucide:heater`. */
  icon: string;
  /** What was searched for: it comes along as a keyword. */
  query: string;
  existing: ExistingIcons;
}>();
const emit = defineEmits<{
  saved: [icon: string];
  close: [];
}>();

const hass = useHass();
const t = useStrings();
const toast = useToast();

// Home Assistant's own, at the same size, to see how it sits next to them.
const NEIGHBOURS = ["mdi:lightbulb", "mdi:home", "mdi:thermometer"];

const answer = shallowRef<IconifyIcon>();
const problem = ref<string>();
const name = ref("");
const keywords = ref<string[]>([]);
const saving = ref(false);
const saveProblem = ref<string>();

const load = async () => {
  try {
    const found = await fetchIconifyIcon(hass.value, props.icon, props.query);
    answer.value = found;
    name.value = found.name;
    keywords.value = found.keywords;
  } catch (error) {
    problem.value = t(refusalKey(errorCode(error)));
  }
};
void load();

const cleaned = computed(() => answer.value?.cleaned);
const refusal = computed(() => {
  const refused = answer.value?.refused;
  return refused
    ? t(refusalKey(refused.code), refused.placeholders)
    : undefined;
});

const fullName = computed(() => `${LOCAL_PREFIX}:${name.value}`);
const nameValid = computed(() => isIconName(name.value));
const taken = computed(() =>
  nameValid.value ? nameTaken(name.value, props.existing) : undefined,
);
const canSave = computed(
  () =>
    cleaned.value !== undefined &&
    nameValid.value &&
    !taken.value &&
    !saving.value,
);

const save = async () => {
  if (!canSave.value) {
    return;
  }

  saving.value = true;
  saveProblem.value = undefined;
  try {
    const created = await createLocalIcon(
      hass.value,
      { iconify: props.icon },
      { name: name.value, keywords: keywords.value },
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
        code.startsWith("iconify_") ? refusalKey(code) : saveProblemKey(code),
      ),
    });
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <article class="flex flex-col gap-4" :data-iconify-pick="icon">
    <header class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <h3 class="font-mono text-sm font-semibold break-all text-highlighted">
          {{ icon }}
        </h3>
        <p
          v-if="answer"
          class="mt-0.5 text-[13px]/snug text-muted"
          data-iconify-origin
        >
          {{
            t("icons_page.iconify.from", {
              set: answer.set.name,
              author: answer.set.author,
            })
          }}
          <span class="text-highlighted" data-iconify-license>{{
            t("icons_page.iconify.license", { license: answer.set.license })
          }}</span>
          <template v-if="answer.set.license_url">
            {{ " " }}
            <ULink
              :href="answer.set.license_url"
              target="_blank"
              rel="noopener noreferrer"
              class="font-medium text-primary underline underline-offset-2"
              data-iconify-license-link
            >
              {{ t("icons_page.iconify.see_license") }}
            </ULink>
          </template>
        </p>
      </div>
      <UButton
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-mdi-close"
        :aria-label="t('icons_page.iconify.close')"
        :title="t('icons_page.iconify.close')"
        data-iconify-close
        @click="emit('close')"
      />
    </header>

    <p v-if="!answer && !problem" class="text-[13px] text-muted">
      {{ t("icons_page.upload.cleaning") }}
    </p>

    <UAlert
      v-else-if="problem"
      color="warning"
      variant="subtle"
      icon="i-mdi-cloud-off-outline"
      :title="problem"
      data-iconify-pick-problem
    />

    <UAlert
      v-else-if="refusal"
      color="warning"
      variant="subtle"
      icon="i-mdi-file-cancel-outline"
      :title="t('icons_page.upload.refused')"
      :description="refusal"
      data-refused
    />

    <template v-else-if="cleaned">
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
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
            <path
              v-if="cleaned.secondaryPath"
              :d="cleaned.secondaryPath"
              opacity="0.5"
            />
            <path :d="cleaned.path" />
          </svg>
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
                v-if="cleaned.secondaryPath"
                :d="cleaned.secondaryPath"
                opacity="0.5"
              />
              <path :d="cleaned.path" />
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
        v-if="cleaned.notes.length"
        class="flex flex-col gap-1.5 text-[13px]/snug text-muted"
        data-notes
      >
        <li
          v-for="note in cleaned.notes"
          :key="note.code"
          class="flex gap-2"
          :data-note="note.code"
        >
          <UIcon
            name="i-mdi-information-outline"
            class="mt-0.5 size-4 shrink-0 text-dimmed"
          />
          <span>{{
            t(`icons_page.upload.notes.${note.code}`, note.placeholders)
          }}</span>
        </li>
      </ul>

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
            :color="nameValid && !taken ? undefined : 'error'"
            :highlight="!nameValid || !!taken"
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
            :class="nameValid && !taken ? 'text-muted' : 'text-error'"
            data-name-help
          >
            {{
              !nameValid
                ? t("icons_page.upload.name_invalid")
                : taken
                  ? t("icons_page.iconify.taken", { icon: fullName })
                  : t("icons_page.upload.name_help")
            }}
          </span>
        </label>

        <div class="flex flex-col gap-1.5 text-sm">
          <label for="iconify-keywords" class="font-medium text-highlighted">
            {{ t("icons_page.detail.keywords") }}
          </label>
          <UInputTags
            id="iconify-keywords"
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
    </template>
  </article>
</template>
