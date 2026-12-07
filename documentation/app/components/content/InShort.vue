<script setup lang="ts">
/**
 * The answer to what a page is found for, right under its title.
 *
 * Written as `::in-short` at the top of the Markdown, with about three
 * sentences inside. They stand on their own: somebody who reads only this
 * box has the answer, and so does a search engine or an AI agent that quotes
 * it without the rest of the page.
 */
const { t } = useI18n();
</script>

<template>
  <div
    class="in-short my-8 rounded-xl border border-primary/25 bg-primary/5 px-5 py-4 sm:px-6 sm:py-5"
  >
    <p
      class="not-prose mb-2 flex items-center gap-2 font-display text-sm font-bold tracking-wide text-primary uppercase"
    >
      <UIcon name="i-mdi-lightning-bolt-outline" class="size-4" />
      {{ t("page.inShort") }}
    </p>
    <div class="text-highlighted *:first:mt-0 *:last:mb-0">
      <slot />
    </div>
  </div>
</template>
