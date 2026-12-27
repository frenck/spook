<script setup lang="ts">
import type { FooterColumn } from "@nuxt/ui";

const { t } = useI18n();

const { localTo } = useSiteLanguage();
const { items } = useDocsNavigation();

// The chapters of the tour, named the way the Tour menu of the header names
// them. A new chapter shows up here the moment its file lands.
const chapters = await useTourMenu();

// A comparison and the page to connect an AI app are named by the page itself,
// which is translated: a name for it in the footer would only be a second one
// to keep in step.
function pageTitle(path: string): string {
  const page = items.value?.find((item) => item.path === path);
  const navigation =
    typeof page?.navigation === "object" ? page.navigation : {};
  return navigation.title ?? page?.title ?? path;
}

// A link with a `key` is named by `footer.columns.<key>`, one with a `label`
// already has its name. A page of the site is linked in the language being
// read, where it exists in it.
const columns = computed<FooterColumn[]>(() =>
  [
    {
      key: "tour",
      children: [
        ...chapters.value.map((chapter) => ({
          label: chapter.title,
          to: chapter.to,
        })),
        { key: "straightAnswers", to: "/straight-answers" },
      ],
    },
    {
      key: "docs",
      children: [
        { key: "installation", to: "/installation" },
        { key: "everything", to: "/docs" },
        { key: "firstRepair", to: "/fix-your-first-repair" },
        {
          label: pageTitle("/connect-your-ai-app"),
          to: "/connect-your-ai-app",
        },
        { key: "help", to: "/support" },
      ],
    },
    {
      key: "compare",
      children: [
        "/spook-and-other-tools",
        "/spook-vs-watchman",
        "/spook-vs-haghs",
        "/spook-vs-housekeeper",
        "/spook-vs-ha-mcp",
      ].map((path) => ({ label: pageTitle(path), to: path })),
    },
    {
      key: "about",
      children: [
        { key: "whatIs", to: "/about" },
        { key: "whatsNew", to: "/whats-new" },
        { key: "blog", to: "/blog" },
        { key: "history", to: "/background-and-history" },
        { key: "development", to: "/development" },
        { key: "security", to: "/security" },
        { key: "license", to: "/license" },
      ],
    },
    {
      key: "community",
      children: [
        // GitHub is a name, in every language.
        {
          label: "GitHub",
          to: "https://github.com/frenck/spook",
          target: "_blank",
        },
        {
          key: "discussions",
          to: "https://github.com/frenck/spook/discussions",
          target: "_blank",
        },
        {
          key: "sponsor",
          to: "https://github.com/sponsors/frenck",
          target: "_blank",
        },
        {
          key: "newsletter",
          to: "https://frenck.dev/newsletter/",
          target: "_blank",
        },
      ],
    },
  ].map((column) => ({
    label: t(`footer.columns.${column.key}`),
    children: column.children.map(({ key, label, ...link }) => ({
      ...link,
      label: label ?? t(`footer.columns.${key}`),
      to: outboundLink(localTo(link.to)),
    })),
  })),
);
</script>

<template>
  <UFooter :ui="{ top: 'border-b border-muted' }">
    <template #top>
      <UContainer>
        <!-- Five columns do not fit in two thirds of the width, nor stacked
             one under the other on a phone: the logo takes a quarter on a
             wide screen, a phone gets two columns side by side, and a long
             name wraps instead of being cut off. The arrow of an outside
             link then stays inline, behind the last word, rather than up
             against the first line. -->
        <UFooterColumns
          :columns="columns"
          :ui="{
            root: 'xl:grid-cols-4',
            center:
              'grid grid-flow-row grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 lg:grid-cols-5 xl:col-span-3',
            linkLabel: 'whitespace-normal wrap-anywhere',
            linkLabelExternalIcon: 'static align-super',
          }"
        >
          <template #left>
            <div class="mb-3.5 flex items-center gap-2.5">
              <AppLogo />
            </div>
            <p class="max-w-xs text-sm leading-relaxed text-muted">
              {{ t("footer.tagline") }}
            </p>
            <p class="mt-2 text-sm text-muted">
              {{ t("footer.madeWith") }}
              <ULink
                :to="outboundLink('https://frenck.dev')"
                class="text-highlighted"
                >Frenck</ULink
              >.
            </p>
          </template>
        </UFooterColumns>
      </UContainer>
    </template>

    <template #left>
      <!-- On every page, in words a person reads, not only in llms.txt:
           Spook is free, and who it comes from. -->
      <p class="text-xs text-dimmed">© Franck Nijhof · {{ t("home.free") }}</p>
    </template>

    <template #right>
      <p class="text-xs text-dimmed">
        {{ t("footer.notAffiliated") }}
      </p>
    </template>
  </UFooter>
</template>
