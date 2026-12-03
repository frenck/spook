<script setup lang="ts">
/**
 * Asking once for a star on GitHub, quietly, at the bottom of the
 * Overview. Either button is the answer, and it never comes back. When it
 * shows is in `src/star-ask.ts`.
 */
import { useStarAsk } from "../composables/star-ask";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { SPOOK_ON_GITHUB } from "../star-ask";
import SpookGhost from "./SpookGhost.vue";

const hass = useHass();
const t = useStrings();
const { asking, answer } = useStarAsk();

// A middle click opens the link in a tab too, but is no `click`. It is an
// answer all the same.
const answerOnMiddleClick = (event: MouseEvent) => {
  if (event.button === 1) {
    answer();
  }
};
</script>

<template>
  <aside
    v-if="asking"
    class="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-default bg-default px-4 py-3 shadow-xs sm:px-5"
    data-star-ask
  >
    <SpookGhost mood="happy" :size="32" :light="!hass.themes.darkMode" />
    <p class="min-w-50 flex-1 text-[13px] text-muted">
      {{ t("overview.star_ask.text") }}
    </p>
    <div class="flex flex-wrap gap-2">
      <UButton
        :href="SPOOK_ON_GITHUB"
        target="_blank"
        rel="noreferrer"
        external
        size="sm"
        color="neutral"
        variant="outline"
        icon="i-mdi-star-outline"
        data-star
        @click="answer"
        @auxclick="answerOnMiddleClick"
      >
        {{ t("overview.star_ask.star") }}
      </UButton>
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        data-no-thanks
        @click="answer"
      >
        {{ t("overview.star_ask.no_thanks") }}
      </UButton>
    </div>
  </aside>
</template>
