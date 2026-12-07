<script setup lang="ts">
/**
 * Detail folded away until somebody wants it: the fields of an action, the
 * YAML, the long story of how Spook checks something.
 *
 * Written as `::fold{label="How Spook checks this" icon="i-mdi-magnify"}`,
 * with the detail inside. Headings may go inside too.
 *
 * A plain `<details>`, not an accordion: what is folded is in the HTML, for
 * search engines, and for find in page. Chrome, Edge and Firefox search
 * folded text and open the fold on a match. A link to an anchor inside a
 * fold opens it as well: `plugins/folds.client.ts` does that, for every
 * fold on the page at once, so it works before this part of the page has
 * woken up.
 *
 * `opens-with-heading` opens it when somebody arrives at the heading above
 * it: on `/other-features`, a link to an entry opens how to use it.
 */
defineProps<{
  label: string;
  icon?: string;
  opensWithHeading?: boolean;
}>();
</script>

<template>
  <details
    :data-opens-with-heading="opensWithHeading || undefined"
    class="fold group/fold my-4 rounded-lg border border-default open:bg-elevated/30"
  >
    <summary
      class="flex cursor-pointer list-none items-center gap-2.5 rounded-lg px-4 py-3 text-sm font-medium text-highlighted transition-colors hover:bg-elevated/60 [&::-webkit-details-marker]:hidden"
    >
      <UIcon v-if="icon" :name="icon" class="size-4 shrink-0 text-primary" />
      <span class="min-w-0 flex-1">{{ label }}</span>
      <UIcon
        name="i-mdi-chevron-down"
        class="size-5 shrink-0 text-dimmed transition-transform group-open/fold:rotate-180"
      />
    </summary>

    <div class="px-4 pb-4 text-[15px]/6 *:first:mt-1 *:last:mb-0">
      <slot />
    </div>
  </details>
</template>
