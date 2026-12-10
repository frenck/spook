<script setup lang="ts">
/**
 * What the people of this home tell every AI agent before it starts.
 *
 * Saved once the field takes it, when it loses focus (the browser's
 * `change`), never while it is typed, like the panel's other text. The
 * limit shows only once somebody gets near it. Refused, Spook's reason
 * shows under the field, and what was typed stays to fix: a long text is
 * too much to lose over one reason.
 */
import { AGENT_INSTRUCTIONS_LONGEST } from "@spook/shared/websocket/agent-tools-update";
import { tidyText } from "@spook/shared/websocket/settings-update";
import { computed, onScopeDispose, ref, watch } from "vue";
import { instructionsLength } from "../agent-tools";
import { useStrings } from "../composables/strings";

const props = defineProps<{
  /** What Spook holds now. */
  saved: string;
  /** Saves the instructions, and resolves once Home Assistant answered. */
  save: (instructions: string) => Promise<void>;
}>();

const t = useStrings();

// From this many characters on, the count shows.
const NEAR_THE_LIMIT = AGENT_INSTRUCTIONS_LONGEST - 200;

const draft = ref(props.saved);
const saving = ref(false);
const refusal = ref<string>();
// Typed, and not taken by the field yet, or not saved yet.
let edited = false;
// The field let go again while a save was on its way. One save at a time:
// the one running saves what is there once it is answered, so no answer
// ever lands on a text newer than the one it is about.
let again = false;

// Saved elsewhere, like in another browser: shows, unless somebody is
// typing here.
watch(
  () => props.saved,
  (saved) => {
    if (!edited) {
      draft.value = saved;
    }
  },
);

const length = computed(() => instructionsLength(draft.value));

const typed = (value: string) => {
  draft.value = value;
  edited = true;
};

/** Saves what is in the field now, and shows why when Spook refuses it. */
const saveDraft = async (): Promise<void> => {
  const wanted = draft.value;
  if (tidyText(wanted) === props.saved) {
    edited = false;
    refusal.value = undefined;
    return;
  }

  try {
    await props.save(wanted);
  } catch (error) {
    refusal.value =
      (error as { message?: string } | undefined)?.message ||
      t("agents_page.instructions.refused");
    return;
  }

  refusal.value = undefined;
  // As Spook keeps it, the spaces around it off. Typed on while it saved:
  // that is newer, and saves once the field lets go of it.
  if (draft.value === wanted) {
    edited = false;
    draft.value = tidyText(wanted);
  }
};

const take = async () => {
  if (!edited) {
    return;
  }
  if (saving.value) {
    again = true;
    return;
  }

  saving.value = true;
  try {
    // Refused or not: when the field let go again meanwhile, what is there
    // now is another text, and gets its own try.
    do {
      again = false;
      await saveDraft();
    } while (again && edited);
  } finally {
    again = false;
    saving.value = false;
  }
};

// Left before the field took it: what was typed is still meant.
onScopeDispose(() => void take());
</script>

<template>
  <section class="flex flex-col gap-2" data-instructions>
    <header>
      <h2 class="text-sm font-semibold text-highlighted">
        <label for="spook-agent-instructions">
          {{ t("agents_page.instructions.title") }}
        </label>
      </h2>
      <p
        id="spook-agent-instructions-description"
        class="mt-0.5 text-[13px]/snug text-muted"
      >
        {{ t("agents_page.instructions.description") }}
      </p>
    </header>

    <UTextarea
      id="spook-agent-instructions"
      :model-value="draft"
      :placeholder="t('agents_page.instructions.placeholder')"
      :rows="4"
      autoresize
      :maxrows="16"
      :color="refusal ? 'error' : 'primary'"
      :highlight="Boolean(refusal)"
      :aria-invalid="Boolean(refusal) || undefined"
      aria-describedby="spook-agent-instructions-description"
      class="w-full"
      @update:model-value="(value: string | number) => typed(String(value))"
      @change="take"
    />

    <div
      class="flex min-h-5 items-start justify-between gap-3 text-xs"
      aria-live="polite"
    >
      <p v-if="refusal" class="text-error" role="alert" data-refusal>
        {{ refusal }}
      </p>
      <span v-else />
      <span class="flex shrink-0 items-center gap-2">
        <UIcon
          v-if="saving"
          name="i-mdi-loading"
          class="size-4 animate-spin text-dimmed"
          data-saving
        />
        <span
          v-if="length >= NEAR_THE_LIMIT"
          :class="
            length > AGENT_INSTRUCTIONS_LONGEST ? 'text-error' : 'text-muted'
          "
          data-length
        >
          {{
            t("agents_page.instructions.length", {
              count: length,
              longest: AGENT_INSTRUCTIONS_LONGEST,
            })
          }}
        </span>
      </span>
    </div>
  </section>
</template>
