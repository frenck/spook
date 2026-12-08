<script setup lang="ts">
/** A read that failed, said in one line, with Try again beside it. */
import { useStrings } from "../../composables/strings";

defineProps<{
  text: string;
  retrying: boolean;
}>();
const emit = defineEmits<{ retry: [] }>();
const t = useStrings();
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <p role="status" class="min-w-0 flex-1 text-[13px] text-muted">
      {{ text }}
    </p>
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      :icon="retrying ? 'i-mdi-loading' : 'i-mdi-refresh'"
      :ui="{ leadingIcon: retrying ? 'animate-spin' : '' }"
      :aria-disabled="retrying"
      data-xray-retry
      @click="retrying || emit('retry')"
    >
      {{ t("xray.try_again") }}
    </UButton>
  </div>
</template>
