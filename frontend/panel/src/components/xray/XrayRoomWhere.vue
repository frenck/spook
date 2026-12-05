<script setup lang="ts">
/**
 * Where you are, inside a room: the whole home, its floor, the room. The
 * way back keeps the lens and the view it came from.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";

defineProps<{
  area: { name: string };
  floor: string | undefined;
}>();
const t = useStrings();
const route = useRoute();

const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
</script>

<template>
  <nav
    class="flex h-11 max-w-full items-center px-3.5 text-sm"
    :aria-label="t('xray.room.where')"
  >
    <ol class="flex min-w-0 items-center gap-1.5">
      <li class="flex shrink-0 items-center">
        <RouterLink
          :to="wholeHome"
          class="flex items-center gap-1.5 rounded-md font-medium text-(--xray-muted) hover:text-(--xray-highlighted)"
        >
          <UIcon
            name="i-mdi-home-outline"
            class="size-4 text-(--xray-dimmed)"
          />
          {{ t("xray.whole_home") }}
        </RouterLink>
      </li>
      <li
        v-if="floor"
        class="flex min-w-0 items-center gap-1.5 text-(--xray-muted) max-sm:hidden"
      >
        <UIcon
          name="i-mdi-chevron-right"
          class="size-4 shrink-0 text-(--xray-dimmed)"
          aria-hidden="true"
        />
        <span class="truncate">{{ floor }}</span>
      </li>
      <li class="flex min-w-0 items-center gap-1.5">
        <UIcon
          name="i-mdi-chevron-right"
          class="size-4 shrink-0 text-(--xray-dimmed)"
          aria-hidden="true"
        />
        <span
          class="truncate font-semibold text-(--xray-highlighted)"
          aria-current="page"
        >
          {{ area.name }}
        </span>
      </li>
    </ol>
  </nav>
</template>
