<script setup lang="ts">
// A post on the blog, at `/blog/<slug>`. English only: the address has no
// language in front, and the catch-all of the docs keeps `/nl/blog/...`.
const route = useRoute();
const path = `/blog/${String(route.params.slug)}`;

const { t } = useI18n();
const { intlLocale } = useSiteLanguage();
const { github } = useAppConfig();

const { data: post } = await useAsyncData(path, () =>
  queryCollection("blog").path(path).first(),
);
if (!post.value) {
  throw createError({
    statusCode: 404,
    statusMessage: "Page not found",
    fatal: true,
  });
}

const published = isoDate(post.value.date);
const updated = post.value.updated ? isoDate(post.value.updated) : undefined;

const title = post.value.seo?.title || post.value.title;
const description = post.value.seo?.description || post.value.description;
const image = absoluteImage(post.value.image);

useSeoMeta({
  title,
  ogTitle: title,
  description,
  ogDescription: description,
  ogType: "article",
  articlePublishedTime: published,
  // The sitemap reads its `lastmod` from this one.
  articleModifiedTime: updated ?? published,
});

const here = siteUrl(path);

useStructuredData(() => [
  websiteNode(DEFAULT_LANGUAGE),
  frenckNode,
  blogPostingNode({
    url: here,
    title: post.value!.title,
    description,
    date: published,
    updated,
    authors: post.value!.authors,
    image,
  }),
  {
    "@type": "BreadcrumbList",
    itemListElement: [
      { name: "Spook", url: siteUrl("/") },
      { name: t("blog.title"), url: siteUrl("/blog") },
      { name: post.value!.title, url: here },
    ].map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  },
]);

/** A date as people read it: 3 December 2026. */
function readable(date: string): string {
  return new Date(date).toLocaleDateString(intlLocale.value, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

const kind = t(`blog.kinds.${post.value.kind}`);

// The share card: what kind of post, and when, above the title.
defineOgImage("Spook", {
  kind: "docs",
  eyebrow: `${kind} · ${readable(published)}`,
  title,
  description,
  path,
});

const toc = computed(() => post.value?.body?.toc?.links ?? []);

const links = computed(() => [
  {
    icon: "i-mdi-pencil-outline",
    label: t("page.edit"),
    to: `${github.edit}/${post.value?.stem}.${post.value?.extension}`,
    target: "_blank",
  },
  {
    icon: "i-mdi-rss",
    label: t("blog.feed"),
    to: "/blog/feed.xml",
    // A file, not a page of the site: the browser fetches it.
    external: true,
  },
]);
</script>

<template>
  <UContainer v-if="post">
    <UPage>
      <UPageHeader :title="post.title" :description="post.description">
        <template #headline>
          <ULink to="/blog" class="text-primary">
            {{ t("blog.headline") }}
          </ULink>
          <span class="text-dimmed">·</span>
          <span>{{ kind }}</span>
        </template>

        <div class="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          <time :datetime="published">{{ readable(published) }}</time>
          <span v-if="updated">
            {{ t("blog.updated") }}
            <time :datetime="updated">{{ readable(updated) }}</time>
          </span>
        </div>
      </UPageHeader>

      <UPageBody>
        <ContentRenderer :value="post" />
      </UPageBody>

      <template #right>
        <UContentToc
          :title="t('page.onThisPage')"
          :links="toc"
          :ui="{ linkText: 'text-wrap' }"
        >
          <template #bottom>
            <div
              class="hidden lg:block space-y-6"
              :class="{ 'mt-6': toc.length }"
            >
              <USeparator v-if="toc.length" type="dashed" />
              <UPageLinks
                title="Spook"
                :links="links"
                :ui="{ link: 'items-start', linkLabel: 'text-wrap' }"
              />
            </div>
          </template>
        </UContentToc>
      </template>
    </UPage>
  </UContainer>
</template>
