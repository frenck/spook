<script setup lang="ts">
// Older translations still reference the embedded browser.
const { localTo } = useSiteLanguage();
const { t } = useI18n();
</script>

<template>
  <UButton :to="localTo('/icons')" icon="i-mdi-magnify">
    {{ t("nav.icons") }}
  </UButton>
</template>
