<script setup lang="ts">
import IconBrowser from "../components/icons/IconBrowser.vue";

const { t } = useI18n();
const { localTo } = useSiteLanguage();
const route = useRoute();

onMounted(() => {
  if (route.hash && !route.hash.startsWith("#icon-browser")) {
    navigateTo(localTo("/documentation/icons") + route.hash, { replace: true });
  }
});

useSeoMeta({ title: () => t("nav.icons") });
</script>

<template>
  <UContainer class="py-8">
    <div class="flex items-center justify-between gap-4">
      <h1 class="text-4xl font-bold text-highlighted">{{ t("nav.icons") }}</h1>
      <UButton
        :to="localTo('/documentation/icons')"
        variant="ghost"
        icon="i-mdi-book-open-outline"
      >
        {{ t("nav.docs") }}
      </UButton>
    </div>
    <IconBrowser />
  </UContainer>
</template>
