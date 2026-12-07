<script setup lang="ts">
/**
 * In the side of a page opened from a repair: what the repair says is
 * gone, by the name it still has in the configuration, and that X-ray only
 * shows it. A gone thing has no room anymore, so it is said here, never
 * drawn in a room it may have been in.
 */
import type { XrayProblemRepair } from "@spook/shared/websocket/xray-problems";
import { useStrings } from "../../composables/strings";

defineProps<{ repair: XrayProblemRepair }>();
const t = useStrings();

/** An entity ID has a domain in front: `light.tv_backlight`. */
const isEntity = (id: string) => /^[a-z0-9_]+\.[a-z0-9_]+$/u.test(id);
/** A device ID is 32 hex characters. Anything else is an area, floor or label. */
const isDevice = (id: string) => /^[0-9a-f]{32}$/u.test(id);

// The kind is all a gone ID can say: its name went with it.
const kind = (id: string) => {
  if (isEntity(id)) {
    return t("xray.from_repair.gone_entity");
  }
  if (isDevice(id)) {
    return t("xray.from_repair.gone_device");
  }
  return t("xray.from_repair.gone_other");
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
            <span class="block text-sm text-muted">{{ kind(id) }}</span>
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
