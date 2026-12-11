<script setup lang="ts">
/**
 * A section of a page without a box around it: a title, a line beside it,
 * then what it holds. Below the one big thing of a page, a box around every
 * section made every section look the same. Lists in it draw their own
 * lines between the rows.
 */
defineProps<{
  title: string;
}>();
</script>

<template>
  <section class="mt-3">
    <header
      class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 pb-2 sm:px-5"
    >
      <h2 class="font-display text-lg font-semibold text-highlighted">
        {{ title }}
      </h2>
      <slot name="aside" />
    </header>
    <slot />
  </section>
</template>
