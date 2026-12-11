<script setup lang="ts">
/** An icon drawn the way X-ray's pages draw theirs: Nuxt UI's, with a size. */
import type { Icon } from "../src/spook-icons";

defineProps<{ icon: Icon }>();
</script>

<template>
  <UIcon :name="icon" class="size-4" />
</template>
