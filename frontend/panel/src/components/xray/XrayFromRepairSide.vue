<script setup lang="ts">
/**
 * In the side of a page opened from a repair: what the repair says is
 * gone, by the name it still has in the configuration, and that X-ray only
 * shows it. A gone thing has no room anymore, so it is said here, never
 * drawn in a room it may have been in.
 */
import type { XrayProblemRepair } from "@spook/shared/websocket/xray-problems";
import { useStrings } from "../../composables/strings";

const props = defineProps<{ repair: XrayProblemRepair }>();
const t = useStrings();

// What a gone thing was, as Spook says it: its name went with it. Nothing
// when Spook cannot tell: an ID's shape is no proof of its kind.
const kind = (id: string): string | undefined => {
  const gone = props.repair.gone_kinds[id];
  return gone ? t(`xray.from_repair.gone_${gone}`) : undefined;
};
</script>

<template>
  <section class="flex flex-col gap-4" data-xray-from-repair-side>
    <div v-if="repair.gone.length > 0">
      <h3
        class="mb-2 text-xs font-semibold tracking-wider text-muted uppercase"
      >
        {{ t("xray.from_repair.gone_title") }}
      </h3>
      <ul class="flex flex-col gap-2.5">
        <li
          v-for="id in repair.gone"
          :key="id"
          class="flex items-start gap-3"
          :data-xray-from-repair-gone="id"
        >
          <span class="xray-look-row-icon" data-kind="unreachable">
            <UIcon name="i-mdi-link-variant-off" />
          </span>
          <span class="min-w-0 flex-1">
            <code
              class="block text-sm font-semibold break-all text-(--xray-bad)"
              >{{ id }}</code
            >
            <span v-if="kind(id)" class="block text-sm text-muted">{{
              kind(id)
            }}</span>
          </span>
        </li>
      </ul>
    </div>

    <p
      class="rounded-lg border border-dashed border-default px-4 py-3 text-sm text-muted"
    >
      <b class="text-highlighted">{{
        t("xray.from_repair.only_here_title")
      }}</b>
      {{ t("xray.from_repair.only_here") }}
    </p>
  </section>
</template>
