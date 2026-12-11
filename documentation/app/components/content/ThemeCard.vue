<script setup lang="ts">
// One theme in the gallery on the themes page: its dashboard, small, in the
// light or dark of the site, with its name under it. The whole card is the
// link to the page of the theme.
const props = defineProps<{
  // The shot of the theme on a dashboard, by its name in the screenshot tool.
  name: string;
  title: string;
  to: string;
}>();

const { localTo, screenshotLanguage } = useSiteLanguage();
const base = computed(
  () => `/images/screenshots/${screenshotLanguage(props.name)}`,
);

// Out of the way when the filter of the gallery does not want it. The
// attribute, not a class: the CSS of `::theme-filter` looks for it, to
// hide a heading with nothing left under it.
const filter = useThemeFilter();
const theme = themeOfCard(props.name);
const shown = computed(() => !theme || themeMatches(theme, filter.value));
</script>

<template>
  <ULink
    data-theme-card
    :hidden="!shown"
    :to="localTo(to)"
    class="not-prose reveal group flex flex-col gap-3 rounded-2xl bg-(image:--screenshot-backdrop) p-4 ring ring-default transition hover:ring-primary/60"
  >
    <!-- Zoomed in on the top left, where the sidebar and the cards are:
         the whole window, this small, is mostly empty page. Both pictures
         are in the page, CSS shows one. A hidden lazy image is never
         downloaded, so a visitor only loads the one they see. -->
    <div class="aspect-[16/10] overflow-hidden rounded-lg drop-shadow-md">
      <img
        :src="`${base}/light/${name}.webp`"
        alt=""
        loading="lazy"
        class="w-[160%] max-w-none dark:hidden"
      />
      <img
        :src="`${base}/dark/${name}.webp`"
        alt=""
        loading="lazy"
        class="hidden w-[160%] max-w-none dark:block"
      />
    </div>
    <span
      class="font-semibold text-highlighted transition group-hover:text-primary"
    >
      {{ title }}
    </span>
  </ULink>
</template>
