<script setup lang="ts">
// The blog: every post, newest first. English only, so there is no `/nl/blog`.
const { t } = useI18n();
const { language } = useSiteLanguage();

// Only what the list shows: the bodies would ship in the payload of this
// page, and grow with every post.
const { data: posts } = await useAsyncData("blog", () =>
  queryCollection("blog")
    .select("path", "title", "description", "date", "updated", "kind")
    .order("date", "DESC")
    .all(),
);

const title = t("blog.title");
const description = t("blog.description");

// The newest change to any post is when this page last changed. Without
// posts it goes without, rather than claiming the date of the build.
const newest = posts.value?.length
  ? posts.value
      .map((post) => isoDate(post.updated ?? post.date))
      .sort()
      .at(-1)
  : undefined;

useSeoMeta({
  title,
  ogTitle: title,
  description,
  ogDescription: description,
  // The sitemap reads its `lastmod` from this one.
  articleModifiedTime: newest,
});

const here = siteUrl("/blog");
const website = websiteNode(language.value);

useStructuredData(() => [
  website,
  {
    "@type": "Blog",
    "@id": `${here}#blog`,
    name: title,
    description,
    url: here,
    inLanguage: DEFAULT_LANGUAGE,
    isPartOf: { "@id": website["@id"] },
    publisher: { "@id": frenckNode["@id"] },
    blogPost: (posts.value ?? []).map((post) => ({
      "@id": `${siteUrl(post.path)}#article`,
    })),
  },
]);

defineOgImage("Spook", {
  kind: "docs",
  title,
  description,
  path: "/blog",
});

const kinds = {
  release: t("blog.kinds.release"),
  article: t("blog.kinds.article"),
  announcement: t("blog.kinds.announcement"),
};
</script>

<template>
  <UContainer>
    <UPage>
      <UPageHeader :title="title" :description="description">
        <template #links>
          <UButton
            :label="t('blog.feed')"
            icon="i-mdi-rss"
            to="/blog/feed.xml"
            target="_blank"
            color="neutral"
            variant="subtle"
            external
          />
        </template>
      </UPageHeader>

      <UPageBody>
        <UBlogPosts v-if="posts?.length" orientation="vertical">
          <UBlogPost
            v-for="post in posts"
            :key="post.path"
            :to="post.path"
            :title="post.title"
            :description="post.description"
            :date="post.date"
            :badge="{
              label: kinds[post.kind],
              color: 'neutral',
              variant: 'subtle',
            }"
            orientation="horizontal"
            variant="naked"
          />
        </UBlogPosts>

        <!-- Honest about it: nothing here yet, and where the news is now. -->
        <UEmpty
          v-else
          icon="i-mdi-ghost-outline"
          :title="t('blog.empty.title')"
          :description="t('blog.empty.description')"
          :actions="[
            {
              label: t('blog.empty.whatsNew'),
              to: '/whats-new',
              color: 'neutral',
              variant: 'subtle',
            },
          ]"
          variant="naked"
        />
      </UPageBody>
    </UPage>
  </UContainer>
</template>
