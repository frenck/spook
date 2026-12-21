<script setup lang="ts">
import type { NavigationMenuItem } from "@nuxt/ui";

const { sections, currentSection, currentGroup, tabs } = useDocsNavigation();

const route = useRoute();
const { t } = useI18n();
const { language, pagePath, localTo } = useSiteLanguage();

// Fetched while the site is built, the same file the home page reads.
const { data: outside } = await useFetch<{ stars: number | null }>(
  "/api/stats",
);

const chapters = await useTourMenu();

// Blog joins the header with its first post, not before: an empty blog is
// not a place to send anybody.
const { data: hasPosts } = await useAsyncData(
  "blog-has-posts",
  async () => !!(await queryCollection("blog").select("path").first()),
);

// 7482 reads as "7.5k" next to an icon.
const compact = (count: number) =>
  new Intl.NumberFormat(language.value, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);

// Themes, Icons and VS Code have their own place in the header, so they light
// up there, and Docs does not. VS Code is a whole group of the docs: every
// page in it counts.
const onThemes = computed(() => pagePath.value === "/themes");
const onIcons = computed(() => pagePath.value === "/icons");
const onVSCode = computed(() => currentGroup.value?.path === "/vscode");
const docs = computed(() =>
  sections.value.find((section) => section.key === "docs"),
);

// The tour comes first: see what Spook does, then read how. The chapters
// are the Tour's children: the menu on a phone lists them, the one on a
// wide screen shows them as cards (`#tour-content` below).
const items = computed<NavigationMenuItem[]>(() => [
  {
    label: t("nav.tour"),
    icon: "i-mdi-compass-outline",
    value: "tour",
    slot: "tour",
    active:
      pagePath.value.startsWith("/tour") ||
      pagePath.value === "/straight-answers",
    // On a phone, open where there is no docs menu below it to get to.
    defaultOpen: !currentSection.value,
    children: [
      { label: t("nav.wholeTour"), to: localTo("/tour"), exact: true },
      ...chapters.value.map((chapter) => ({
        label: chapter.title,
        to: chapter.to,
        slot: "chapter" as const,
        chapter,
      })),
    ],
  },
  {
    label: t("nav.themes"),
    icon: "i-mdi-palette-outline",
    to: localTo("/themes"),
    active: onThemes.value,
  },
  {
    label: t("nav.icons"),
    icon: "i-mdi-shape-outline",
    to: localTo("/icons"),
    active: onIcons.value,
  },
  {
    label: t("nav.vscode"),
    icon: "i-mdi-microsoft-visual-studio-code",
    to: localTo("/vscode"),
    active: onVSCode.value,
  },
  {
    label: t("nav.docs"),
    icon: docs.value?.icon,
    to: docs.value?.to,
    active:
      currentSection.value?.key === "docs" &&
      !onThemes.value &&
      !onIcons.value &&
      !onVSCode.value,
  },
  ...(hasPosts.value
    ? [
        {
          label: t("nav.blog"),
          icon: "i-mdi-post-outline",
          to: localTo("/blog"),
          active: pagePath.value.startsWith("/blog"),
        },
      ]
    : []),
]);

// Which menu of the header is open. Going somewhere closes it, also when the
// pointer is still on it after selecting a chapter.
const openMenu = ref("");
watch(
  () => route.path,
  () => {
    openMenu.value = "";
  },
);

// The rest of the story, at the bottom of the menu on a phone.
const more = computed(() => [
  { label: t("nav.straightAnswers"), to: localTo("/straight-answers") },
  { label: t("nav.whatsNew"), to: localTo("/whats-new") },
  { label: t("nav.about"), to: localTo("/about") },
]);
</script>

<template>
  <!-- The header is taller with the tabs of the docs under it. Said on the
       page itself, so whatever sticks below the header knows: see
       `main.css`. The header's own row and the top of the menu on a phone
       stay as tall as they were. -->
  <Html :class="tabs.length ? 'docs-tabs' : undefined" />

  <UHeader
    :to="localTo('/')"
    title="Spook"
    :ui="{
      center: 'flex-1 justify-center',
      container: 'h-16',
      header: 'h-16',
    }"
  >
    <template #title>
      <AppLogo />
    </template>

    <!-- A short wait before the Tour opens under a passing pointer: the
         panel is big, and the way to Themes runs right past it. The icons
         wait for a wide screen: just past the phone menu, German with Blog
         does not fit with them. -->
    <UNavigationMenu
      v-model="openMenu"
      :items="items"
      variant="link"
      :delay-duration="150"
      :ui="{
        linkLeadingIcon: 'hidden xl:inline-flex',
        root: 'static',
        viewportWrapper: 'inset-x-0 w-auto px-4 sm:px-6 lg:px-8',
        viewport: 'max-w-5xl',
      }"
    >
      <template #tour-content>
        <TourMenu :chapters="chapters" />
      </template>
    </UNavigationMenu>

    <template #right>
      <UContentSearchButton />
      <LanguageSwitcher />
      <UColorModeButton />
      <!-- The star count is proof, not a request: it only says how many
           people already did. -->
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-mdi-github"
        :to="outboundLink('https://github.com/frenck/spook')"
        target="_blank"
        :aria-label="
          outside?.stars
            ? t('nav.githubStars', { count: outside.stars })
            : t('nav.github')
        "
      >
        <span
          v-if="outside?.stars"
          class="hidden items-center gap-0.5 font-mono text-xs lg:inline-flex"
        >
          <UIcon name="i-mdi-star" class="size-3.5 text-primary" />
          {{ compact(outside.stars) }}
        </span>
      </UButton>
      <UButton
        :label="t('nav.install')"
        icon="i-mdi-download"
        :to="INSTALL_URL"
        target="_blank"
        size="sm"
        class="hidden sm:inline-flex"
      />
    </template>

    <template v-if="tabs.length" #bottom>
      <DocsTabs />
    </template>

    <!-- The menu on a phone: the same items, the Tour opening in place, then
         the pages of the area you are in. Everything at once was sixty pages
         to scroll past. -->
    <template #body>
      <UNavigationMenu
        :items="items"
        orientation="vertical"
        class="-mx-2.5"
        :ui="{ link: 'py-2.5 text-base', linkLeadingIcon: 'size-5' }"
      >
        <template #chapter="{ item }">
          <TourShot
            :name="item.chapter.screenshot"
            class="h-10 w-15 shrink-0"
          />
          <span class="min-w-0 text-start">
            <span class="block font-medium text-highlighted">
              {{ item.label }}
            </span>
            <span class="block text-sm font-normal text-muted">
              {{ item.chapter.description }}
            </span>
          </span>
        </template>
      </UNavigationMenu>

      <USeparator class="my-4" />
      <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <ULink
          v-for="link in more"
          :key="link.to"
          :to="link.to"
          class="text-muted hover:text-highlighted"
        >
          {{ link.label }}
        </ULink>
      </div>
      <UButton
        :label="t('nav.install')"
        icon="i-mdi-download"
        :to="INSTALL_URL"
        target="_blank"
        block
        class="mt-4 sm:hidden"
      />

      <template v-if="currentSection">
        <USeparator class="my-4" />
        <p
          class="mb-2 font-mono text-[11px] font-semibold tracking-[0.08em] text-dimmed uppercase"
        >
          {{ t(`nav.${currentSection.key}`) }}
        </p>
        <DocsSidebar all-groups />
      </template>
    </template>
  </UHeader>
</template>
