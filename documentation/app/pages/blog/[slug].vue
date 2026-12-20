<script setup lang="ts">
// A post on the blog, at `/blog/<slug>`. A post that asked for a translation
// is also at `/nl/blog/<slug>`, from the collection of its language, the
// same way as the docs. There is no `/nl/blog`: the index stays English.
const route = useRoute();
const path = `/blog/${String(route.params.slug)}`;

const { t } = useI18n();
const { language, translated, intlLocale, localTo } = useSiteLanguage();
const { github } = useAppConfig();

const collection = translated.value
  ? `blog_${collectionCode(language.value)}`
  : "blog";

const { data: post } = await useAsyncData(
  `${language.value}:${path}`,
  async () => {
    const found = await queryCollection(collection as "blog")
      .path(path)
      .first();
    if (!found || !translated.value) {
      return found;
    }

    // A translation is only served while its English post asks for one.
    // After that it is left over until the pipeline removes it, and nothing
    // updates it any more.
    const english = await queryCollection("blog")
      .path(path)
      .select("translate")
      .first();
    return english?.translate ? found : null;
  },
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

const here = siteUrl(inLanguage(path, language.value));

useStructuredData(() => [
  websiteNode(language.value),
  frenckNode,
  blogPostingNode({
    url: here,
    language: language.value,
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
      { name: "Spook", url: siteUrl(localTo("/")) },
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

// The share card: the post's own picture when it has one, made at the size
// of a card. Otherwise what kind of post, and when, above the title.
if (image) {
  useSeoMeta({
    ogImage: image,
    ogImageWidth: 1200,
    ogImageHeight: 630,
    ogImageAlt: post.value.imageAlt,
    twitterCard: "summary_large_image",
    twitterImage: image,
    twitterImageAlt: post.value.imageAlt,
  });
} else {
  defineOgImage("Spook", {
    kind: "docs",
    eyebrow: `${kind} · ${readable(published)}`,
    title,
    description,
    path,
  });
}

const toc = computed(() => post.value?.body?.toc?.links ?? []);

// A translated post has no "Edit this page": it is regenerated from the
// English one. What is wrong with it gets reported instead.
const links = computed(() => [
  translated.value
    ? {
        icon: "i-mdi-message-alert-outline",
        label: t("language.report"),
        to: translationReportUrl(language.value, route.path),
        target: "_blank",
      }
    : {
        icon: "i-mdi-pencil-outline",
        label: t("page.edit"),
        to: outboundLink(
          `${github.edit}/${post.value?.stem}.${post.value?.extension}`,
        ),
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
        <TranslationNotice v-if="translated" />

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
