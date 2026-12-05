<script setup lang="ts">
/**
 * Now or Today, in the Energy lens. A link each, so it is in the address:
 * a link opens what it was made in, and back goes back. Now is the lens
 * without it.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import type { EnergyWhen } from "../../xray-energy-home";

defineProps<{ when: EnergyWhen }>();
const t = useStrings();
const route = useRoute();

const items = computed(() => {
  const query = Object.fromEntries(
    Object.entries(route.query).filter(([key]) => key !== "energy"),
  );
  return [
    { when: "now", icon: "i-mdi-lightning-bolt", to: { query } },
    {
      when: "today",
      icon: "i-mdi-calendar-today",
      to: { query: { ...query, energy: "today" } },
    },
  ] as const;
});
</script>

<template>
  <nav
    class="xray-segments"
    :aria-label="t('xray.energy.when.label')"
    data-xray-energy-when
  >
    <RouterLink
      v-for="item in items"
      :key="item.when"
      :to="item.to"
      :aria-current="item.when === when ? 'page' : undefined"
      :data-xray-energy-when="item.when"
    >
      <UIcon :name="item.icon" class="size-4" />
      {{ t(`xray.energy.when.${item.when}`) }}
    </RouterLink>
  </nav>
</template>
