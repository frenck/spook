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
