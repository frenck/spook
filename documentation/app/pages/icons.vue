<script setup lang="ts">
import IconBrowser from "../components/icons/IconBrowser.vue";

const { t } = useI18n();
const { localTo, screenshotLanguage, intlLocale } = useSiteLanguage();
const config = useRuntimeConfig();
const route = useRoute();

onMounted(() => {
  if (route.hash && !route.hash.startsWith("#icon-browser")) {
    navigateTo(localTo("/documentation/icons") + route.hash, { replace: true });
  }
});

useSeoMeta({ title: () => t("nav.icons") });

// The share card: the headline of the browser, with the ghost's icons on a
// dashboard next to it: the same picture as the icons page of the docs.
const screenshot = SHARE_SCREENSHOTS["/documentation/icons"]!;
const iconCount = Number(config.public.iconCount ?? 0);
defineOgImage("Spook", {
  kind: "docs",
  eyebrow: t("nav.icons"),
  title: iconCount
    ? t("icons.headline", { count: iconCount.toLocaleString(intlLocale.value) })
    : t("nav.icons"),
  description: t("icons.intro"),
  path: route.path,
  screenshot,
  language: screenshotLanguage(screenshot),
});
</script>

<template>
  <UContainer class="pb-16">
    <IconBrowser>
      <template #links>
        <UButton
          :to="localTo('/documentation/icons')"
          variant="ghost"
          icon="i-mdi-book-open-outline"
        >
          {{ t("nav.docs") }}
        </UButton>
      </template>
    </IconBrowser>
  </UContainer>
</template>
