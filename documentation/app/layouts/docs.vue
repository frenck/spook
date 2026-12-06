<script setup lang="ts">
const { pagePath } = useSiteLanguage();
</script>

<template>
  <UContainer>
    <UPage>
      <template v-if="pagePath !== '/themes'" #left>
        <UPageAside>
          <DocsSidebar />
        </UPageAside>
      </template>

      <slot />
    </UPage>
  </UContainer>
</template>
