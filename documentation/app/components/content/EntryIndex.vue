<script setup lang="ts">
/**
 * Every entry of the page on one screen: its name, one line of what it does,
 * and a jump to it. Grouped the way the page is, by its `##` headings.
 *
 * Written as `::entry-index` in the Markdown. It reads the headings and the
 * sentence below each from the page itself, see `utils/entries.ts`, so
 * there is no list here to keep in step with the page.
 */
const { t } = useI18n();
const page = inject(shownPageKey, ref(null));

const groups = computed(() => entryIndex(page.value?.body as never));
</script>

<template>
  <nav :aria-label="t('page.entryIndex')" class="not-prose my-8 space-y-8">
    <section v-for="group in groups" :key="group.id">
      <p
        class="mb-3 flex items-center gap-2 font-mono text-xs font-medium tracking-[0.14em] text-primary uppercase"
      >
        {{ group.title }}
        <span class="text-muted">{{ group.entries.length }}</span>
      </p>

      <div class="grid gap-2 sm:grid-cols-2">
        <NuxtLink
          v-for="entry in group.entries"
          :key="entry.id"
          :to="`#${entry.id}`"
          class="group flex flex-col gap-1 rounded-xl px-3.5 py-3 ring ring-default transition hover:ring-primary/60"
        >
          <span
            class="flex items-center gap-1.5 font-display font-bold text-highlighted"
          >
            {{ entry.title }}
            <UIcon
              name="i-mdi-arrow-down"
              class="ms-auto size-4 shrink-0 text-dimmed transition group-hover:translate-y-0.5 group-hover:text-primary"
            />
          </span>
          <span v-if="entry.summary" class="text-sm/5 text-muted">
            {{ entry.summary }}
          </span>
        </NuxtLink>
      </div>
    </section>
  </nav>
</template>
