<script setup lang="ts">
/**
 * On top of one automation or script: its kind, when it last ran, its
 * name, whether it is working, and how much it reaches.
 */
import type { XrayReachPlace } from "@spook/shared/websocket/xray-reach";
import { useStrings } from "../../composables/strings";

defineProps<{
  place: XrayReachPlace;
  /** When it last ran, in words; null when it never ran. */
  ran: string | null | undefined;
  /** How much it reaches: "Devices: 19. Rooms: 7." */
  reaches: string;
}>();
const t = useStrings();
</script>

<template>
  <header data-xray-place-head>
    <div class="mb-2 flex flex-wrap gap-1.5">
      <UBadge
        :label="t(`xray.uses.place.kind.${place.kind}`)"
        :icon="
          place.kind === 'automation'
            ? 'i-mdi-robot-outline'
            : 'i-mdi-script-text-outline'
        "
        color="neutral"
        variant="outline"
      />
      <UBadge
        v-if="ran !== undefined"
        :label="
          ran === null
            ? t('xray.uses.place.never_ran')
            : t('xray.uses.place.ran', { when: ran })
        "
        icon="i-mdi-clock-outline"
        color="neutral"
        variant="outline"
        data-xray-place-ran
      />
    </div>
    <h2 class="font-display text-2xl font-bold text-highlighted">
      {{ place.name }}
    </h2>
    <p class="mt-1 text-sm text-muted" data-xray-place-lead>
      {{ t(`xray.uses.place.lead.${place.off ?? "ok"}`) }}
    </p>
    <p class="mt-1 text-sm text-muted" data-xray-place-reaches>
      {{ reaches }}
    </p>
    <p
      v-if="place.blueprint"
      class="mt-1 text-sm text-muted"
      data-xray-place-blueprint
    >
      {{ t("xray.uses.place.blueprint", { name: place.blueprint }) }}
    </p>
  </header>
</template>
