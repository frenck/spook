<script setup lang="ts">
defineProps<{ group: string }>();
const { localTo } = useSiteLanguage();
const { t } = useI18n();
</script>

<template>
  <p class="not-prose my-4 text-left not-italic">
    <UButton
      :to="`${localTo('/icons')}?group=${group}`"
      color="neutral"
      variant="outline"
      size="sm"
      icon="i-mdi-magnify"
    >
      {{ t("icons.showGroup") }}
    </UButton>
  </p>
</template>
