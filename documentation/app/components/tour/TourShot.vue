<script setup lang="ts">
// The screenshot a part of the tour opens with, small, for the Tour menu.
// The name next to it says what it is, so the picture has nothing to add
// for a screen reader.
defineProps<{ name: string }>();

const { screenshot } = useSiteLanguage();
</script>

<template>
  <div
    class="relative overflow-hidden rounded-lg bg-(image:--screenshot-backdrop) ring ring-default"
  >
    <!-- Both are in the page, CSS shows one. A hidden lazy image is never
         downloaded, and the menu only renders while it is open. -->
    <img
      :src="screenshot(name, 'light')"
      alt=""
      loading="lazy"
      class="absolute inset-x-[8%] top-3 w-[84%] rounded-sm drop-shadow-lg dark:hidden"
    />
    <img
      :src="screenshot(name, 'dark')"
      alt=""
      loading="lazy"
      class="absolute inset-x-[8%] top-3 hidden w-[84%] rounded-sm drop-shadow-lg dark:block"
    />
  </div>
</template>
