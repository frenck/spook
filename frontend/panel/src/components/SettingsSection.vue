<script setup lang="ts">
/**
 * A part of the Settings page: a heading, a line on what it is about, and
 * its cards. The heading takes the focus when a link jumps to the part.
 */
defineProps<{
  /** Its name in the address, like `skipped` in `?section=skipped`. */
  section: string;
  title: string;
  intro: string;
}>();
</script>

<template>
  <section
    :aria-labelledby="`settings-${section}`"
    class="flex scroll-mt-28 flex-col gap-4"
    :data-section="section"
  >
    <header>
      <h2
        :id="`settings-${section}`"
        tabindex="-1"
        class="text-lg font-semibold text-highlighted outline-none"
      >
        {{ title }}
      </h2>
      <p class="mt-0.5 text-sm text-muted">{{ intro }}</p>
    </header>

    <slot />
  </section>
</template>
