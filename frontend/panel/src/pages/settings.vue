<script setup lang="ts">
/** Settings: Spook's own settings, by what they are about. */
import OwnSettings from "../components/OwnSettings.vue";
import { useStrings } from "../composables/strings";

const t = useStrings();
</script>

<template>
  <div class="flex flex-col gap-4">
    <p class="text-sm text-muted">{{ t("settings_page.intro") }}</p>

    <OwnSettings />
  </div>
</template>
