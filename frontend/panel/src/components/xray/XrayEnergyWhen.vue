<script setup lang="ts">
/**
 * Now, Today or Always on, in the Energy lens. A link each, so it is in
 * the address: a link opens what it was made in, and back goes back. Now
 * is the lens without it.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { POWER_SLEEP_OFF_ICON } from "../../spook-icons";
import type { EnergyShows } from "../../xray-energy-home";

defineProps<{ when: EnergyShows }>();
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
    {
      when: "always_on",
      icon: POWER_SLEEP_OFF_ICON,
      to: { query: { ...query, energy: "always_on" } },
    },
  ] as const;
});
</script>

<template>
  <!-- Three of them: on the narrowest phone they wrap, never cut off. -->
  <nav
    class="xray-segments flex-wrap"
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
