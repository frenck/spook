<script setup lang="ts">
/**
 * Every device Spook discovers, to search through: the device, the
 * integration made for it, and how Spook hears it.
 *
 * Written as `::discovery-catalog` in the Markdown. The rows come from
 * Spook's discovery catalog when the site builds, see
 * `modules/discovery-catalog.ts`, so a new entry is on the page without
 * anybody touching it.
 */
const props = defineProps<{ devices?: DiscoveryDevice[] }>();

const { t } = useI18n();

const search = ref("");
const protocol = ref<"all" | DiscoveryProtocol>("all");

const devices = computed(() => props.devices ?? []);

function count(value: "all" | DiscoveryProtocol): number {
  return devices.value.filter(
    (row) => value === "all" || row.protocols.includes(value),
  ).length;
}

const filters = computed(() =>
  (["all", ...DISCOVERY_PROTOCOLS] as const)
    .map((value) => ({
      label: t(`discovery.protocol.${value}`),
      value,
      badge: count(value),
    }))
    .filter((filter) => filter.badge > 0),
);

const shown = computed(() => {
  const query = search.value.trim().toLowerCase();

  return devices.value.filter((row) => {
    if (protocol.value !== "all" && !row.protocols.includes(protocol.value)) {
      return false;
    }

    return (
      !query ||
      row.device.toLowerCase().includes(query) ||
      row.integration.toLowerCase().includes(query)
    );
  });
});
</script>

<template>
  <div class="not-prose my-6 space-y-4">
    <div class="flex flex-col gap-3">
      <UInput
        v-model="search"
        icon="i-mdi-magnify"
        :placeholder="t('discovery.placeholder')"
        :aria-label="t('discovery.placeholder')"
        class="w-full"
      />
      <!-- Buttons, not tabs: seven of them wrap on a phone, and the sliding
           marker of tabs does not. -->
      <div class="flex flex-wrap gap-1.5">
        <UButton
          v-for="filter in filters"
          :key="filter.value"
          :label="filter.label"
          :aria-pressed="protocol === filter.value"
          :color="protocol === filter.value ? 'primary' : 'neutral'"
          :variant="protocol === filter.value ? 'solid' : 'outline'"
          size="xs"
          @click="protocol = filter.value"
        >
          <template #trailing>
            <span class="tabular-nums opacity-70">{{ filter.badge }}</span>
          </template>
        </UButton>
      </div>
    </div>

    <ul
      class="max-h-[32rem] divide-y divide-default overflow-y-auto rounded-xl ring ring-default"
      :aria-label="t('discovery.label')"
    >
      <li
        v-for="row in shown"
        :key="`${row.integration}-${row.device}`"
        class="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:gap-4"
      >
        <div class="min-w-0 flex-1">
          <p class="font-medium text-highlighted">{{ row.device }}</p>
          <p class="text-sm text-muted">
            <ULink
              :to="outboundLink(row.url)"
              target="_blank"
              class="text-primary hover:underline"
            >
              {{ row.integration }}
            </ULink>
            <span v-if="row.builtIn"> · {{ t("discovery.builtIn") }} </span>
          </p>
        </div>

        <div class="flex shrink-0 flex-wrap gap-1.5">
          <UBadge
            v-for="heard in row.protocols"
            :key="heard"
            :label="t(`discovery.protocol.${heard}`)"
            as="a"
            :href="`#${heard}`"
            color="neutral"
            variant="subtle"
            size="sm"
          />
        </div>
      </li>

      <li v-if="!shown.length" class="px-4 py-8 text-center text-muted">
        {{ t("discovery.none") }}
      </li>
    </ul>
  </div>
</template>
