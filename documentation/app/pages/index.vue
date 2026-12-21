<script setup lang="ts">
// The words of the home page are the site's own words, `home.*` in
// `locales/`, so they are translated together with the menus and buttons.
// `content/index.md` is the same page in plain Markdown, for assistants.
const { t } = useI18n();
const {
  language,
  translated,
  localTo,
  intlLocale,
  screenshot,
  shareScreenshot,
} = useSiteLanguage();

// Under `/nl` only once the site's own words are in Dutch.
if (translated.value && !isTranslated("/", language.value)) {
  throw createError({
    statusCode: 404,
    statusMessage: "Page not found",
    fatal: true,
  });
}

const title = t("home.meta.title");
const description = t("home.meta.description");

useSeoMeta({
  titleTemplate: "",
  title,
  ogTitle: title,
  description,
  ogDescription: description,
});

// This page in plain Markdown, `content/index.md`, for assistants and
// agents. In English only.
useHead({
  link: translated.value
    ? []
    : [
        {
          rel: "alternate",
          type: "text/markdown",
          href: siteUrl("/raw/index.md"),
        },
      ],
});

// Counted from the documentation, so they grow with Spook.
const counts = await useSpookCounts();

// About one in four Home Assistant installations shares analytics, so the
// Open Home Foundation estimates the real number as four times the count.
// The same estimate is used here.
const ANALYTICS_SHARE = 4;

// Numbers from outside these docs, fetched while the site is built.
const { data: outside } = await useFetch<{
  installations: number | null;
  stars: number | null;
  release: { version: string; date: string } | null;
}>("/api/stats");

// What Spook is, for search engines and AI assistants. The version comes from
// the newest release, fetched while the site is built, and is left out when
// GitHub could not be reached.
useStructuredData(() => [
  websiteNode(language.value),
  frenckNode,
  {
    "@type": "SoftwareApplication",
    "@id": SPOOK_ID,
    name: "Spook",
    description,
    url: siteUrl("/"),
    applicationCategory: "HomeApplication",
    applicationSubCategory: "Home Assistant custom integration",
    operatingSystem: "Home Assistant",
    installUrl: siteUrl("/installation"),
    downloadUrl: "https://github.com/frenck/spook/releases",
    softwareRequirements: t("home.requires"),
    license: "https://opensource.org/license/mit",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
    author: { "@id": frenckNode["@id"] },
    sameAs: ["https://github.com/frenck/spook"],
    ...(outside.value?.release && {
      softwareVersion: outside.value.release.version.replace(/^v/, ""),
      dateModified: outside.value.release.date,
    }),
  },
]);

// The numbers under the hero: how many homes run Spook, how many people
// starred it, and how much is in it. The labels say what each number is to
// somebody who has never seen Spook: "Checks on your home", not "Repairs".
const { iconCount, checkCount, agentToolCount } = useRuntimeConfig().public;

const stats = computed(() => [
  ...(outside.value?.installations
    ? [
        {
          value: outside.value.installations * ANALYTICS_SHARE,
          label: t("home.stats.installations"),
          to: "https://analytics.home-assistant.io/custom_integrations",
        },
      ]
    : []),
  ...(outside.value?.stars
    ? [
        {
          value: outside.value.stars,
          label: t("home.stats.stars"),
          to: "https://github.com/frenck/spook/stargazers",
        },
      ]
    : []),
  {
    value: checkCount,
    label: t("home.stats.checks"),
    to: localTo("/happiness"),
  },
  {
    value: counts.value.actions,
    label: t("home.stats.actions"),
    to: localTo("/actions"),
  },
  {
    value: agentToolCount,
    label: t("home.stats.agentTools"),
    to: localTo("/ai-agent-tools"),
  },
  {
    value: iconCount,
    label: t("home.stats.icons"),
    to: localTo("/icons"),
  },
]);

const install = INSTALL_URL;

// The share card: the hero, the repairs it finds, and two numbers that sell.
defineOgImage("Spook", {
  kind: "home",
  eyebrow: t("home.share.eyebrow"),
  title: t("home.share.title"),
  screenshot: shareScreenshot("repairs-list"),
  stats: [
    ...(outside.value?.installations
      ? [
          {
            value: (
              outside.value.installations * ANALYTICS_SHARE
            ).toLocaleString(intlLocale.value),
            label: t("home.share.installations"),
          },
        ]
      : []),
    { value: counts.value.repairs, label: t("home.share.repairs") },
  ],
});

// What Spook adds to automations, as things a person wants done. The real
// name sits under each in small type: it is how you find it in the editor,
// never the headline.
const tricks = [
  { text: t("home.automations.snooze"), name: "automation.snooze" },
  { text: t("home.automations.stale"), name: "spook.stale" },
  { text: t("home.automations.cooldown"), name: "spook.cooldown" },
  { text: t("home.automations.fade"), name: "light.fade" },
  { text: t("home.automations.cron"), name: "spook.cron" },
];

// Three small stories of a home that changed, before any feature has a
// name. Each one is something Spook really catches: things that are gone
// but still used, on a dashboard too, and batteries that ran low.
const stories = [
  { icon: "i-mdi-lightbulb-question-outline", text: t("home.problem.lamp") },
  { icon: "i-mdi-power-plug-off-outline", text: t("home.problem.plug") },
  {
    icon: "i-mdi-battery-alert-variant-outline",
    text: t("home.problem.battery"),
  },
];

const steps = [
  {
    icon: "i-mdi-numeric-1-circle-outline",
    title: t("home.steps.install"),
    description: t("home.steps.installText"),
  },
  {
    icon: "i-mdi-numeric-2-circle-outline",
    title: t("home.steps.setUp"),
    description: t("home.steps.setUpText"),
  },
  {
    icon: "i-mdi-numeric-3-circle-outline",
    title: t("home.steps.see"),
    description: t("home.steps.seeText"),
  },
];

// The objections people raise before they install, answered right where
// they decide: the first of each group on the straight answers page.
const { data: answers } = await useAsyncData(
  `home-answers-${language.value}`,
  () => queryAnswers(language.value),
);
const honest = computed(
  () => answers.value?.groups.map((group) => group.questions[0]) ?? [],
);

// The themes, counted from the cards of the theme gallery: one card is one
// theme. Only the number goes in the page, not the gallery.
const { data: themeCount } = await useAsyncData(
  "home-theme-count",
  async () => {
    const gallery = await queryCollection("docs").path("/themes").first();

    const countCards = (node: unknown): number => {
      if (!Array.isArray(node)) {
        return 0;
      }

      const [tag, , ...children] = node;
      return (
        (tag === "theme-card" ? 1 : 0) +
        children.reduce((total, child) => total + countCards(child), 0)
      );
    };

    const nodes = (gallery?.body as { value?: unknown[] } | undefined)?.value;
    return (nodes ?? []).reduce<number>(
      (total, node) => total + countCards(node),
      0,
    );
  },
);

// The dashboard in the gallery. It is not in the frame of `Screenshot`, so it
// asks for its size itself.
const dashboardSizes = useScreenshotSizes("spook-dashboard");

// Rendered like every code block in the docs: highlighted, with the file
// name on top and a copy button.
const { data: example } = await useAsyncData("home-example", () =>
  queryCollection("snippets").path("/data/snippets/weekday-morning").first(),
);
</script>

<template>
  <div>
    <UPageHero
      orientation="horizontal"
      :ui="{
        // The screenshot keeps a readable width, whatever the language. A
        // title that does not fit next to it wraps instead of pushing it.
        container:
          'lg:grid-cols-[minmax(0,1.1fr)_minmax(26rem,0.9fr)] py-16 sm:py-24 lg:py-28',
        wrapper: 'fade-away',
        headline:
          'mb-7 flex items-center gap-3 font-mono text-xs uppercase tracking-[0.1em] text-muted',
        // Chinese characters fill the whole line height: at 0.98 two lines
        // of them touch.
        title:
          'text-[clamp(2.5rem,4.6vw,4.5rem)] sm:text-[clamp(2.5rem,4.6vw,4.5rem)] leading-[0.98] [&:lang(zh)]:leading-[1.15] [&:lang(ja)]:leading-[1.15] tracking-[-0.04em] hyphens-auto',
        description: 'max-w-[30rem]',
      }"
    >
      <template #headline>
        <img
          src="/images/spook-ghost.png"
          alt=""
          class="ghost-float size-11 drop-shadow-[0_0_18px_rgb(36_254_253/0.45)]"
        />
        <i18n-t
          keypath="home.headline"
          tag="span"
          scope="global"
          class="leading-snug"
        >
          <template #br><br /></template>
        </i18n-t>
      </template>

      <template #title>
        <span class="block text-balance">
          {{ t("home.titleStart") }}
        </span>
        <span class="block text-balance text-primary">{{
          t("home.titleEnd")
        }}</span>
      </template>

      <!-- On a phone the picture comes right under the title: next to the
           text it would land below the fold, and the first screen would be
           words only. The desktop one sits in the default slot below. A
           hidden lazy image is never downloaded, so each visitor loads one. -->
      <template #description>
        <Screenshot
          class="lg:hidden"
          name="panel-hero-ring"
          :alt="t('home.heroAlt')"
        />
        {{ t("home.description") }}
      </template>

      <template #links>
        <UButton
          size="xl"
          icon="i-mdi-download"
          :to="install"
          target="_blank"
          :label="t('cta.install')"
          class="dark:shadow-(--glow-cyan-sm)"
        />
        <UButton
          size="xl"
          color="neutral"
          variant="ghost"
          trailing-icon="i-mdi-arrow-right"
          :to="localTo('/tour')"
          :label="t('cta.seeWhatIDo')"
        />
        <div
          class="mt-6 flex basis-full flex-wrap gap-x-5 gap-y-1 font-mono text-xs text-dimmed"
        >
          <span>{{ t("home.free") }}</span>
          <span aria-hidden="true" class="text-(--ui-border-accented)">/</span>
          <span>{{ t("home.requires") }}</span>
          <span aria-hidden="true" class="text-(--ui-border-accented)">/</span>
          <span>{{ t("home.noYaml") }}</span>
        </div>
      </template>

      <!-- The panel, not a list of repairs: Spook does far more than find
           ghosts. Drifts up a little slower than the page as you scroll on. -->
      <Screenshot
        class="drift hidden lg:block"
        name="panel-hero-ring"
        :alt="t('home.heroAlt')"
      />
    </UPageHero>

    <!-- Proof, small: the numbers, and who makes it -->
    <section class="border-y border-muted">
      <UContainer class="py-8">
        <div
          class="grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-3 lg:grid-cols-6"
        >
          <NuxtLink
            v-for="stat in stats"
            :key="stat.label"
            :to="outboundLink(stat.to)"
            :target="stat.to.startsWith('https:') ? '_blank' : undefined"
            class="group border-s border-default ps-5"
          >
            <p
              class="font-display text-[clamp(1.625rem,3vw,2.125rem)] font-bold leading-tight tracking-tight text-highlighted"
            >
              <CountUp :value="stat.value" />
            </p>
            <p
              class="mt-1.5 font-mono text-[11.5px] tracking-wide text-muted group-hover:text-highlighted"
            >
              {{ stat.label }}
            </p>
          </NuxtLink>
        </div>

        <div
          class="mt-8 flex flex-col gap-x-12 gap-y-4 lg:flex-row lg:items-baseline lg:justify-between"
        >
          <p
            v-if="outside?.installations"
            class="max-w-3xl font-mono text-[11px] text-dimmed"
          >
            {{ t("home.estimate") }}
          </p>

          <i18n-t
            keypath="home.madeBy"
            tag="p"
            scope="global"
            class="text-sm leading-relaxed text-muted lg:ms-auto lg:shrink-0"
          >
            <template #frenck>
              <ULink
                :to="localTo('/background-and-history#about-the-author')"
                class="font-medium text-highlighted underline"
                >Frenck</ULink
              >
            </template>
          </i18n-t>
        </div>
      </UContainer>
    </section>

    <!-- The problem, as three tiny stories, before any feature has a name -->
    <UPageSection
      :headline="t('home.problem.headline')"
      :title="t('home.problem.title')"
      :ui="{ header: 'reveal', title: 'mx-auto max-w-3xl' }"
    >
      <ul class="reveal-stagger grid gap-4 md:grid-cols-3">
        <li
          v-for="story in stories"
          :key="story.icon"
          class="flex items-start gap-4 rounded-xl border border-default bg-muted p-5 sm:p-6"
        >
          <span
            class="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring ring-primary/25"
          >
            <UIcon :name="story.icon" class="size-6" />
          </span>
          <p class="text-base leading-relaxed text-default">
            {{ story.text }}
          </p>
        </li>
      </ul>

      <p
        class="reveal flex items-center justify-center gap-3 font-display text-[clamp(1.25rem,2.4vw,1.625rem)] font-semibold leading-snug tracking-[-0.01em] text-highlighted"
      >
        <img
          src="/images/spook-ghost.png"
          alt=""
          class="ghost-float size-9 shrink-0 drop-shadow-[0_0_14px_rgb(36_254_253/0.4)]"
        />
        <span>{{ t("home.problem.closing") }}</span>
      </p>
    </UPageSection>

    <!-- From here the story, one idea per block: plain words first, the
         real name second, and a picture on every one. The pictures take
         turns left and right on a desktop. On a phone they come first, so
         no block is words only on the first screen of it. -->

    <!-- Finds what broke: the repairs, and the devices that wait for an
         integration -->
    <UPageSection
      orientation="horizontal"
      :headline="t('home.repairs.headline')"
      :title="t('home.repairs.title')"
      :description="t('home.repairs.description', { count: counts.repairs })"
      class="border-t border-muted"
      :ui="{ wrapper: 'order-last lg:order-none', header: 'reveal' }"
    >
      <template #body>
        <UButton
          :to="localTo('/all-repairs')"
          :label="t('home.repairs.all')"
          size="lg"
          color="neutral"
          variant="link"
          trailing-icon="i-mdi-arrow-right"
          class="px-0"
        />

        <!-- Discovery, smaller: a second way of finding what needs you.
             No light-only screenshot here, the dark theme has none. -->
        <div
          class="reveal mt-8 flex items-start gap-4 rounded-xl border border-default bg-muted p-5 sm:p-6"
        >
          <span
            class="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring ring-primary/25"
          >
            <UIcon name="i-mdi-access-point-network" class="size-6" />
          </span>
          <div>
            <p class="font-display text-lg font-semibold text-highlighted">
              {{ t("home.repairs.discoveryTitle") }}
            </p>
            <p class="mt-1 leading-relaxed text-muted">
              {{ t("home.repairs.discoveryText") }}
            </p>
            <ULink
              :to="localTo('/discovery')"
              class="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary"
            >
              {{ t("home.repairs.discoveryLink") }}
              <UIcon name="i-mdi-arrow-right" class="size-4" />
            </ULink>
          </div>
        </div>
      </template>

      <Screenshot
        name="repair-automation-unknown-devices"
        :alt="t('home.repairs.alt')"
        from="right"
      />
    </UPageSection>

    <!-- One number for your home: happiness, and the panel it lives in -->
    <UPageSection
      orientation="horizontal"
      reverse
      :headline="t('home.happiness.headline')"
      :title="t('home.happiness.title')"
      :description="t('home.happiness.description')"
      :links="[
        {
          label: t('home.happiness.more'),
          to: localTo('/happiness'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
          class: 'px-0',
        },
        {
          label: t('home.happiness.panel'),
          to: localTo('/panel'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
          class: 'px-0',
        },
      ]"
      class="border-t border-muted"
      :ui="{ header: 'reveal' }"
    >
      <!-- The card, not the panel: the hero already shows the panel -->
      <Screenshot
        name="happiness-card"
        :alt="t('home.happiness.alt')"
        from="left"
        class="mx-auto w-full max-w-lg"
      />
    </UPageSection>

    <!-- X-ray: what the panel shows, next to what it counts. Across the page
         and not next to the text, as a whole house needs the width. It also
         keeps the turns left and right going for the blocks around it. -->
    <UPageSection
      :headline="t('home.xray.headline')"
      :title="t('home.xray.title')"
      :description="t('home.xray.description')"
      :links="[
        {
          label: t('home.xray.more'),
          to: localTo('/xray'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
        },
      ]"
      class="border-t border-muted"
      :ui="{ header: 'reveal', title: 'mx-auto max-w-3xl' }"
    >
      <Screenshot
        name="panel-xray"
        :alt="t('home.xray.alt')"
        class="mx-auto w-full max-w-4xl"
      />
    </UPageSection>

    <!-- Automations that do more. Always on ink: dark is where Spook looks
         best, and it breaks the story up halfway. -->
    <div class="dark border-t border-muted bg-(image:--gradient-haunt)">
      <UPageSection
        orientation="horizontal"
        :headline="t('home.automations.headline')"
        :title="t('home.automations.title')"
        :description="t('home.automations.description')"
        :links="[
          {
            label: t('cta.install'),
            icon: 'i-mdi-download',
            to: install,
            target: '_blank',
            size: 'lg',
            class: 'shadow-(--glow-cyan-sm)',
          },
          {
            label: t('cta.takeTour'),
            to: localTo('/tour/automations'),
            size: 'lg',
            color: 'neutral',
            variant: 'ghost',
            trailingIcon: 'i-mdi-arrow-right',
          },
        ]"
        :ui="{ wrapper: 'order-last lg:order-none', header: 'reveal' }"
      >
        <template #body>
          <ul class="reveal-stagger flex flex-col gap-4">
            <li
              v-for="trick in tricks"
              :key="trick.name"
              class="border-s-2 border-primary/40 ps-4"
            >
              <p class="text-base leading-snug text-highlighted">
                {{ trick.text }}
              </p>
              <code class="mt-1 block font-mono text-xs text-dimmed">
                {{ trick.name }}
              </code>
            </li>
          </ul>
          <p class="mt-6 text-sm leading-relaxed text-muted">
            {{
              t("home.automations.counts", {
                actions: counts.actions,
                triggers: counts.triggers,
                conditions: counts.conditions,
                integrations: counts.integrations,
              })
            }}
          </p>
          <ULink
            :to="localTo('/code-editor')"
            class="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary"
          >
            {{ t("home.automations.codeEditor") }}
            <UIcon name="i-mdi-arrow-right" class="size-4" />
          </ULink>
        </template>

        <div class="w-full">
          <UTabs
            :items="[
              {
                label: t('home.automations.editor'),
                icon: 'i-mdi-cursor-default-click-outline',
                slot: 'editor',
              },
              {
                label: t('home.automations.yaml'),
                icon: 'i-mdi-code-braces',
                slot: 'yaml',
              },
            ]"
            variant="link"
            class="w-full"
          >
            <template #editor>
              <Screenshot
                name="automation-editor"
                :alt="t('home.automations.alt')"
              />
            </template>
            <template #yaml>
              <ContentRenderer v-if="example" :value="example" class="w-full" />
            </template>
          </UTabs>
          <p class="text-center text-sm text-muted">
            {{ t("home.automations.example") }}
          </p>
        </div>
      </UPageSection>
    </div>

    <!-- Helpers: the little ones, short -->
    <UPageSection
      orientation="horizontal"
      reverse
      :headline="t('home.helpers.headline')"
      :title="t('home.helpers.title')"
      :description="t('home.helpers.description', { count: counts.helpers })"
      :links="[
        {
          label: t('home.helpers.all'),
          to: localTo('/helpers'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
          class: 'px-0',
        },
      ]"
      class="border-t border-muted"
      :ui="{ header: 'reveal' }"
    >
      <!-- A tall dialog: kept narrow, so it does not tower over the text -->
      <Screenshot
        name="helper-calibration"
        :alt="t('home.helpers.alt')"
        from="left"
        class="mx-auto w-full max-w-md"
      />
    </UPageSection>

    <!-- Looks: themes, icons and cards. No picture left or right here
         either: a small gallery, the prettiest stop of the page. -->
    <UPageSection
      :headline="t('home.looks.headline')"
      :title="t('home.looks.title')"
      :description="t('home.looks.description')"
      class="border-t border-muted"
      :ui="{ header: 'reveal', title: 'mx-auto max-w-3xl' }"
    >
      <div class="grid gap-6 lg:grid-cols-5">
        <!-- Themes. The swatch switcher of the theme gallery goes here once
             it exists, to swap the dashboard below. Until then: one theme,
             and the way to all of them. -->
        <article
          class="reveal flex flex-col gap-5 rounded-2xl border border-default bg-muted p-5 sm:p-6 lg:col-span-3"
        >
          <!-- Zoomed in on the top left, like the cards of the gallery: the
               whole window, this small, is mostly empty page. Both pictures
               are in the page, CSS shows one, and only that one loads. -->
          <div
            class="overflow-hidden rounded-xl bg-(image:--screenshot-backdrop) p-3 ring ring-default sm:p-4"
          >
            <div
              class="aspect-[16/10] overflow-hidden rounded-lg drop-shadow-md"
            >
              <img
                :src="screenshot('theme-spook-dashboard', 'light')"
                :alt="t('home.looks.themesAlt')"
                loading="lazy"
                class="w-[140%] max-w-none dark:hidden"
              />
              <img
                :src="screenshot('theme-spook-dashboard', 'dark')"
                :alt="t('home.looks.themesAlt')"
                loading="lazy"
                class="hidden w-[140%] max-w-none dark:block"
              />
            </div>
          </div>
          <div>
            <h3 class="font-display text-xl font-semibold text-highlighted">
              {{ t("home.looks.themesTitle", { count: themeCount ?? 0 }) }}
            </h3>
            <p class="mt-2 leading-relaxed text-muted">
              {{ t("home.looks.themesText") }}
            </p>
            <ULink
              :to="localTo('/themes')"
              class="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary"
            >
              {{ t("home.looks.themesAll") }}
              <UIcon name="i-mdi-arrow-right" class="size-4" />
            </ULink>
          </div>
        </article>

        <!-- Cards and badges, on the dashboard that has them all -->
        <article
          class="reveal flex flex-col gap-5 rounded-2xl border border-default bg-muted p-5 sm:p-6 lg:col-span-2"
        >
          <div
            class="overflow-hidden rounded-xl bg-(image:--screenshot-backdrop) p-3 ring ring-default sm:p-4"
          >
            <img
              v-bind="dashboardSizes?.light"
              :src="screenshot('spook-dashboard', 'light')"
              :alt="t('home.looks.cardsAlt')"
              loading="lazy"
              class="w-full rounded-lg drop-shadow-md dark:hidden"
            />
            <img
              v-bind="dashboardSizes?.dark"
              :src="screenshot('spook-dashboard', 'dark')"
              :alt="t('home.looks.cardsAlt')"
              loading="lazy"
              class="hidden w-full rounded-lg drop-shadow-md dark:block"
            />
          </div>
          <div>
            <h3 class="font-display text-xl font-semibold text-highlighted">
              {{ t("home.looks.cardsTitle") }}
            </h3>
            <p class="mt-2 leading-relaxed text-muted">
              {{ t("home.looks.cardsText") }}
            </p>
            <ULink
              :to="localTo('/dashboards')"
              class="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary"
            >
              {{ t("home.looks.cardsAll") }}
              <UIcon name="i-mdi-arrow-right" class="size-4" />
            </ULink>
          </div>
        </article>

        <!-- Icons: drawn here, not a screenshot, each next to the icon of
             Material Design Icons it belongs with -->
        <article
          class="reveal flex flex-col gap-5 rounded-2xl border border-default bg-muted p-5 sm:p-6 lg:col-span-5"
        >
          <div class="max-w-2xl">
            <h3 class="font-display text-xl font-semibold text-highlighted">
              {{
                t("home.looks.iconsTitle", {
                  count: iconCount.toLocaleString(intlLocale),
                })
              }}
            </h3>
            <p class="mt-2 leading-relaxed text-muted">
              {{ t("home.looks.iconsText") }}
            </p>
          </div>
          <HomeIconPairs />
          <ULink
            :to="localTo('/icons')"
            class="inline-flex items-center gap-1.5 text-sm font-medium text-primary"
          >
            {{ t("home.looks.iconsFind") }}
            <UIcon name="i-mdi-arrow-right" class="size-4" />
          </ULink>
        </article>
      </div>
    </UPageSection>

    <!-- AI agents. There is no screenshot of a conversation yet, so a sketch
         of one, plain text in the page, without any app around it. -->
    <UPageSection
      orientation="horizontal"
      :headline="t('home.agents.headline')"
      :title="t('home.agents.title')"
      :description="t('home.agents.description')"
      :links="[
        {
          label: t('home.agents.more'),
          to: localTo('/connect-your-ai-app'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
          class: 'px-0',
        },
      ]"
      class="border-t border-muted"
      :ui="{ wrapper: 'order-last lg:order-none', header: 'reveal' }"
    >
      <template #body>
        <p class="text-sm leading-relaxed text-muted">
          {{ t("home.agents.admins") }}
        </p>
        <p
          class="mt-6 flex items-center gap-3 font-display text-lg font-semibold text-highlighted"
        >
          <img
            src="/images/spook-ghost.png"
            alt=""
            class="ghost-float size-8 shrink-0 drop-shadow-[0_0_14px_rgb(36_254_253/0.4)]"
          />
          <span>{{ t("home.agents.wink") }}</span>
        </p>
      </template>

      <ConversationSketch
        class="reveal-right"
        :question="t('home.agents.question')"
        :answer="t('home.agents.answer')"
      />
    </UPageSection>

    <!-- VS Code: the same Spook, for people who write their YAML. The
         whole window, so it reads as an editor at a glance. -->
    <UPageSection
      orientation="horizontal"
      reverse
      :headline="t('home.vscode.headline')"
      :title="t('home.vscode.title')"
      :description="t('home.vscode.description')"
      :links="[
        {
          label: t('home.vscode.more'),
          to: localTo('/vscode'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
          class: 'px-0',
        },
        {
          label: t('home.vscode.install'),
          to: localTo('/vscode-installation'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
          class: 'px-0',
        },
      ]"
      class="border-t border-muted"
      :ui="{ header: 'reveal' }"
    >
      <Screenshot
        name="vscode-window"
        :alt="t('home.vscode.alt')"
        from="left"
        class="w-full"
      />
    </UPageSection>

    <UPageSection
      :headline="t('home.steps.headline')"
      :title="t('home.steps.title')"
      :features="steps"
      :ui="{ header: 'reveal', features: 'reveal-stagger' }"
      :links="[
        {
          label: t('home.steps.guide'),
          to: localTo('/installation'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
        },
      ]"
      class="border-t border-muted"
    />

    <!-- What others say, word for word and linked -->
    <HomeQuotes />

    <!-- The honest bits, before anyone has to ask -->
    <UPageSection
      :headline="t('home.answers.headline')"
      :title="t('home.answers.title')"
      :description="t('home.answers.description')"
      class="border-t border-muted"
      :links="[
        {
          label: t('home.answers.all'),
          to: localTo('/straight-answers'),
          variant: 'link',
          color: 'neutral',
          trailingIcon: 'i-mdi-arrow-right',
        },
      ]"
    >
      <UPageGrid class="reveal-stagger">
        <UPageCard
          v-for="item in honest"
          :key="item.question"
          :title="item.question"
          :description="item.answer"
          :to="localTo('/straight-answers')"
          variant="subtle"
          :ui="{
            title: 'text-lg font-display',
            description: 'line-clamp-4',
          }"
        />
      </UPageGrid>
    </UPageSection>

    <!-- Who makes this: a person, not a project. The ghost stands in until
         there is a photo of Frenck on the site. -->
    <UContainer class="py-14 lg:py-24">
      <div class="reveal mx-auto max-w-2xl text-center">
        <img
          src="/images/spook-ghost.png"
          alt=""
          class="mx-auto mb-5 size-10 opacity-90"
        />
        <h2
          class="font-display text-[clamp(1.5rem,3vw,2.125rem)] font-bold leading-tight tracking-[-0.02em] text-highlighted"
        >
          {{ t("home.frenck.title") }}
        </h2>
        <p class="mt-4 text-lg leading-relaxed text-muted [text-wrap:pretty]">
          {{ t("home.frenck.text") }}
        </p>
        <ULink
          :to="localTo('/background-and-history')"
          class="mt-5 inline-flex items-center gap-1.5 font-mono text-xs text-dimmed underline hover:text-highlighted"
        >
          {{ t("home.frenck.link") }}
          <UIcon name="i-mdi-arrow-right" class="size-3.5" />
        </ULink>
      </div>
    </UContainer>

    <!-- Call to action, with the one indulgent glow -->
    <div class="relative overflow-hidden border-t border-muted">
      <div
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 bg-(image:--gradient-glow)"
      />
      <UContainer class="relative py-4 lg:py-8">
        <UPageCTA
          variant="naked"
          :links="[
            {
              label: t('cta.install'),
              icon: 'i-mdi-download',
              to: install,
              target: '_blank',
              size: 'lg',
              class: 'dark:shadow-(--glow-cyan-sm)',
            },
            {
              label: t('cta.star'),
              icon: 'i-mdi-github',
              to: outboundLink('https://github.com/frenck/spook'),
              target: '_blank',
              size: 'lg',
              color: 'neutral',
              variant: 'outline',
            },
          ]"
        >
          <template #title>
            <img
              src="/images/spook-ghost.png"
              alt=""
              class="ghost-float mx-auto mb-6 size-16 drop-shadow-[0_0_24px_rgb(36_254_253/0.5)]"
            />
            <i18n-t keypath="cta.ready" scope="global">
              <template #booo>
                <span class="text-primary">{{ t("cta.booo") }}</span>
              </template>
            </i18n-t>
          </template>
          <template #description>
            <i18n-t keypath="home.end.description" scope="global">
              <template #link>
                <ULink
                  :to="localTo('/support')"
                  class="text-highlighted underline"
                  >{{ t("home.end.link") }}</ULink
                >
              </template>
            </i18n-t>
          </template>
        </UPageCTA>
      </UContainer>
    </div>
  </div>
</template>
