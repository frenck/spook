<script setup lang="ts">
/**
 * On top of one thing: where it is, from the whole home down, and for a
 * device the lenses that have a page for one, the way a room offers its
 * own. Under Who uses it, Picture or List as well.
 */
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery, type XrayLens } from "../../composables/xray-lens";
import type { XrayView } from "../../composables/xray-view";
import XrayLenses from "./XrayLenses.vue";
import XrayViews from "./XrayViews.vue";

const props = defineProps<{
  focus: XrayFocus;
  title: string;
  /** The lens of the page, when it offers lenses: only on a device. */
  lens?: XrayLens;
  /** The view, when it offers Picture and List. */
  view?: XrayView;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();
const t = useStrings();
const route = useRoute();

/** The whole home, in the view the person came from. */
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

/** Its room, the lens and view kept the way the whole home keeps them. */
const areaRoute = computed(() => {
  const area = props.focus.area?.id ?? null;
  return {
    path:
      area === null
        ? "/xray/no-room"
        : `/xray/area/${encodeURIComponent(area)}`,
    query: keptQuery(route.query),
  };
});
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <nav
      class="xray-float flex h-11 max-w-full items-center self-start px-3.5 text-sm"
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
            <span class="max-sm:sr-only">{{ t("xray.whole_home") }}</span>
          </RouterLink>
        </li>
        <li
          v-if="focus.floor"
          class="flex min-w-0 items-center gap-1.5 text-(--xray-muted) max-md:hidden"
        >
          <UIcon
            name="i-mdi-chevron-right"
            class="size-4 shrink-0 text-(--xray-dimmed)"
            aria-hidden="true"
          />
          <span class="truncate">{{ focus.floor.name }}</span>
        </li>
        <li class="flex min-w-0 items-center gap-1.5">
          <UIcon
            name="i-mdi-chevron-right"
            class="size-4 shrink-0 text-(--xray-dimmed)"
            aria-hidden="true"
          />
          <RouterLink
            :to="areaRoute"
            class="truncate rounded-md font-medium text-(--xray-muted) hover:text-(--xray-highlighted)"
          >
            {{ focus.area?.name ?? t("xray.room.door.no_room") }}
          </RouterLink>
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
            {{ title }}
          </span>
        </li>
      </ol>
    </nav>

    <XrayLenses
      v-if="lens"
      :lens="lens"
      device
      class="xray-float max-w-full overflow-x-auto"
    />
    <XrayViews
      v-if="view"
      :view="view"
      class="xray-float ms-auto"
      @choose="emit('choose', $event)"
    />
  </div>
</template>
