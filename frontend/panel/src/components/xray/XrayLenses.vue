<script setup lang="ts">
/**
 * The lenses of X-ray: each asks its own question of the same home. A link
 * each, like the views, so the lens is in the address: a link opens the
 * lens it was made in, and back goes back to the one before.
 *
 * Only the lenses that are built, and inside a room, on a device or on an
 * automation or script only the ones with a page for one. The view, and anything else the address says, stays as it
 * is: a room stays the room.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { FIRST_LENS, LENSES, type XrayLens } from "../../composables/xray-lens";

const props = defineProps<{
  lens: XrayLens;
  /** Inside a room: only the lenses that have a page for one. */
  room?: boolean;
  /** On a device: only the lenses that have a page for one. */
  device?: boolean;
  /** On an automation or script: only the lenses that have a page for one. */
  place?: boolean;
  /**
   * Where the other lenses go, for a page only one lens has, like a floor:
   * the whole home. Without, the same page.
   */
  away?: string;
  /** On a floor: the lenses with a page for one stay on it, not `away`. */
  floor?: boolean;
}>();
const t = useStrings();
const route = useRoute();

const lenses = computed(() =>
  LENSES.filter(
    (item) =>
      item.live &&
      (!props.room || item.room) &&
      (!props.device || item.device) &&
      (!props.place || item.place),
  ).map((item) => {
    // Rooms is X-ray without a lens in the address: a link of before is
    // the same link now.
    const query = Object.fromEntries(
      Object.entries(route.query).filter(([key]) => key !== "lens"),
    );
    return {
      ...item,
      to: {
        ...(props.away &&
        item.lens !== props.lens &&
        !(props.floor && item.floor)
          ? { path: props.away }
          : {}),
        query: item.lens === FIRST_LENS ? query : { ...query, lens: item.lens },
      },
    };
  }),
);
</script>

<template>
  <nav
    class="xray-views xray-lenses"
    :aria-label="t('xray.lenses.label')"
    data-xray-lenses
  >
    <RouterLink
      v-for="item in lenses"
      :key="item.lens"
      :to="item.to"
      :aria-current="item.lens === lens ? 'page' : undefined"
      :data-xray-lens="item.lens"
    >
      <UIcon :name="item.icon" class="size-4" />
      {{ t(`xray.lenses.${item.lens}`) }}
    </RouterLink>
  </nav>
</template>
