<script setup lang="ts">
// What the Tour menu of the header opens: every published part of the tour,
// each with its picture, and the way to the rest of the story below.
import type { TourChapter } from "~/composables/useTourMenu";

defineProps<{ chapters: TourChapter[] }>();

const { t } = useI18n();
const { localTo } = useSiteLanguage();

const more = computed(() => [
  { label: t("nav.straightAnswers"), to: localTo("/straight-answers") },
  { label: t("nav.whatsNew"), to: localTo("/whats-new") },
  { label: t("nav.about"), to: localTo("/about") },
]);
</script>

<template>
  <div class="p-4">
    <ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <li v-for="chapter in chapters" :key="chapter.to">
        <ULink
          :to="chapter.to"
          class="group flex h-full flex-col rounded-xl p-2 ring ring-default transition hover:ring-primary/60 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
        >
          <TourShot :name="chapter.screenshot" class="h-24" />
          <span
            class="mx-1 mt-2.5 font-display text-base font-bold text-highlighted"
          >
            {{ chapter.title }}
          </span>
          <span class="mx-1 mb-0.5 text-sm text-muted">
            {{ chapter.description }}
          </span>
        </ULink>
      </li>
    </ul>

    <div
      class="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-default pt-3 text-sm"
    >
      <ULink
        v-for="link in more"
        :key="link.to"
        :to="link.to"
        class="text-muted hover:text-highlighted"
      >
        {{ link.label }}
      </ULink>
      <ULink
        :to="localTo('/tour')"
        class="ms-auto inline-flex items-center gap-1 font-medium text-primary"
      >
        {{ t("nav.wholeTour") }}
        <UIcon name="i-mdi-arrow-right" class="size-4" />
      </ULink>
    </div>
  </div>
</template>
