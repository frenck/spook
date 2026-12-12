<script setup lang="ts">
/**
 * A sketch of a conversation with an AI agent: one question, one answer.
 * Plain text in the page, without any app around it, so it never passes
 * for a screenshot. The caption says so too, unless the page says it once
 * for a few of them.
 */
withDefaults(
  defineProps<{ question: string; answer: string; caption?: boolean }>(),
  { caption: true },
);

const { t } = useI18n();
</script>

<template>
  <figure
    class="mx-auto w-full max-w-lg rounded-2xl border border-dashed border-accented p-5 sm:p-6"
  >
    <div class="flex flex-col gap-4">
      <p
        class="ms-auto max-w-[85%] rounded-2xl rounded-ee-sm bg-primary px-4 py-2.5 text-inverted"
      >
        {{ question }}
      </p>
      <p
        class="me-auto max-w-[85%] rounded-2xl rounded-es-sm bg-elevated px-4 py-2.5 leading-relaxed text-highlighted"
      >
        {{ answer }}
      </p>
    </div>
    <figcaption
      v-if="caption"
      class="mt-5 text-center font-mono text-[11px] text-dimmed"
    >
      {{ t("home.agents.sketch") }}
    </figcaption>
  </figure>
</template>
