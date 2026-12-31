<script setup lang="ts">
/**
 * Where you are in X-ray: the whole home, then each step down to this
 * page. No name is ever cut: it all flows as one line of text, and a long
 * name wraps onto the next line like a sentence does.
 *
 * On a phone the whole home is its house alone. Its name stays, for a
 * screen reader and as its title, and the house is a whole finger wide:
 * a box of its own in the line, so it never reaches over the name beside
 * or under it. A crumb that floats drops its own padding there, the house
 * makes it as tall as a finger already.
 */
import type { RouteLocationRaw } from "vue-router";
import { useStrings } from "../../composables/strings";

/** One step down from the whole home. The last one is this page. */
export interface XrayCrumbStep {
  name: string;
  /** Where it leads, for a step before this page. */
  to?: RouteLocationRaw;
  /** Left out below this width, where a step less leaves room for the page. */
  hide?: "sm" | "md";
}

defineProps<{
  /** The whole home, the way the person came from it. */
  home: RouteLocationRaw;
  steps: XrayCrumbStep[];
}>();
const t = useStrings();

const HIDE = { sm: "max-sm:hidden", md: "max-md:hidden" } as const;
</script>

<template>
  <nav
    class="flex max-w-full items-center text-sm"
    :aria-label="t('xray.room.where')"
    data-xray-crumb
  >
    <!-- One flow of text: a long name wraps like a sentence, never alone. -->
    <ol class="min-w-0">
      <li class="inline">
        <RouterLink
          :to="home"
          :title="t('xray.whole_home')"
          class="inline-flex items-center gap-1.5 rounded-md align-top font-medium whitespace-nowrap text-(--xray-muted) hover:text-(--xray-highlighted) max-sm:-my-px max-sm:size-11 max-sm:justify-center max-sm:align-middle"
          data-xray-crumb-home
        >
          <UIcon
            name="i-mdi-home-outline"
            class="size-4 shrink-0 text-(--xray-dimmed)"
            aria-hidden="true"
          />
          <span class="max-sm:sr-only">{{ t("xray.whole_home") }}</span>
        </RouterLink>
      </li>
      <li
        v-for="(step, index) in steps"
        :key="index"
        class="inline"
        :class="step.hide && HIDE[step.hide]"
      >
        <UIcon
          name="i-mdi-chevron-right"
          class="mx-1 inline-block size-4 align-[-3px] text-(--xray-dimmed) rtl:-scale-x-100"
          aria-hidden="true"
        />
        <span
          v-if="index === steps.length - 1"
          class="font-semibold wrap-break-word text-(--xray-highlighted)"
          aria-current="page"
        >
          {{ step.name }}
        </span>
        <RouterLink
          v-else-if="step.to"
          :to="step.to"
          class="rounded-md font-medium wrap-break-word text-(--xray-muted) hover:text-(--xray-highlighted)"
        >
          {{ step.name }}
        </RouterLink>
        <span v-else class="wrap-break-word text-(--xray-muted)">
          {{ step.name }}
        </span>
      </li>
    </ol>
  </nav>
</template>
