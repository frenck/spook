<script setup lang="ts">
/**
 * Picture or List: the two ways X-ray shows the home. A link each, so the
 * view is in the address: a link opens the same view, and back goes back.
 * The lens stays as it is.
 */
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import type { XrayView } from "../../composables/xray-view";

defineProps<{ view: XrayView }>();
const emit = defineEmits<{ choose: [view: XrayView] }>();
const t = useStrings();
const route = useRoute();

const VIEWS = [
  { view: "picture", icon: "i-mdi-home-outline" },
  { view: "list", icon: "i-mdi-format-list-bulleted" },
] as const;

// A mark filters the list alone: the picture leaves it behind, so the list
// is whole again on the way back.
const queryOf = (chosen: XrayView) =>
  chosen === "list"
    ? { ...route.query, view: chosen }
    : {
        ...Object.fromEntries(
          Object.entries(route.query).filter(([key]) => key !== "mark"),
        ),
        view: chosen,
      };
</script>

<template>
  <nav class="xray-views" :aria-label="t('xray.views.label')" data-xray-views>
    <RouterLink
      v-for="item in VIEWS"
      :key="item.view"
      :to="{ query: queryOf(item.view) }"
      :aria-current="item.view === view ? 'page' : undefined"
      :data-xray-view="item.view"
      @click="emit('choose', item.view)"
    >
      <UIcon :name="item.icon" class="size-4" />
      {{ t(`xray.views.${item.view}`) }}
    </RouterLink>
  </nav>
</template>
