<script setup lang="ts">
/** A card of the panel: a header with an icon and a title, rows below. */
import type { Component } from "vue";

defineProps<{
  title: string;
  /** A name like `i-mdi-ghost`, or an icon of Spook's own set. */
  icon: string | Component;
  /** A class for the icon's colour, like `text-warning`. */
  iconClass?: string;
}>();
</script>

<template>
  <section
    class="overflow-hidden rounded-lg border border-default bg-default shadow-xs"
  >
    <header
      class="flex items-center gap-2.5 border-b border-muted px-4 py-3.5 sm:px-5"
    >
      <UIcon
        :name="icon"
        class="size-4.5"
        :class="iconClass ?? 'text-primary'"
      />
      <h2 class="font-sans text-sm font-semibold text-highlighted">
        {{ title }}
      </h2>
      <div class="ms-auto">
        <slot name="aside" />
      </div>
    </header>
    <slot />
  </section>
</template>
