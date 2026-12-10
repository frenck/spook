<script setup lang="ts">
/**
 * On top of one thing: where it is, from the whole home down, and for a
 * device the lenses that have a page for one, the way a room offers its
 * own. Under What uses it, Picture or List as well.
 */
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { floorTo, keptQuery, type XrayLens } from "../../composables/xray-lens";
import type { XrayView } from "../../composables/xray-view";
import XrayCrumb, { type XrayCrumbStep } from "./XrayCrumb.vue";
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

/**
 * Its floor where there is room for it, its room, and the thing itself.
 * The floor leads there for a lens with a page for one floor: on a page
 * with lenses, the one it shows.
 */
const crumbSteps = computed((): XrayCrumbStep[] => [
  ...(props.focus.floor
    ? [
        {
          name: props.focus.floor.name,
          to: props.lens && floorTo(props.focus.floor, props.lens, route.query),
          hide: "md" as const,
        },
      ]
    : []),
  {
    name: props.focus.area?.name ?? t("xray.room.door.no_room"),
    to: areaRoute.value,
  },
  { name: props.title },
]);
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <XrayCrumb
      class="xray-float min-h-11 self-start px-3.5 py-1.5 max-sm:py-0"
      :home="wholeHome"
      :steps="crumbSteps"
    />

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
