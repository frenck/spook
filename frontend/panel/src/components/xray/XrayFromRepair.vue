<script setup lang="ts">
/**
 * Over a page opened from a repair: which one, and the way back to it. The
 * same bar on every page "Show in X-ray" leads to. Nothing when the repair
 * is not open anymore.
 *
 * Behind X-ray's own door in the sidebar there is only X-ray, so the way
 * back goes through Home Assistant to Spook's panel.
 */
import type { XrayProblemRepair } from "@spook/shared/websocket/xray-problems";
import { computed, inject } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { backQuery, repairKey } from "../../composables/xray-from-repair";
import { DOOR, navigateInHomeAssistant, useHass } from "../../hass";
import { lookIcon, repairTitle } from "../../xray-problems";

const props = defineProps<{ repair: XrayProblemRepair }>();
const t = useStrings();
const hass = useHass();

const door = inject(DOOR, "spook");

const title = computed(() => repairTitle(hass.value, props.repair));

const route = useRoute();

// Back in the view of Findings it was opened from, like Most urgent.
const query = computed(() => backQuery(repairKey(props.repair), route.query));
const outside = computed(
  () =>
    `/spook/repairs/findings?${Object.entries(query.value)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&")}`,
);

const goOutside = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(outside.value)) {
    event.preventDefault();
  }
};
</script>

<template>
  <!--
    As wide as its words on every page, never the full width. Under 480 px
    the sentence takes the width, and the way back goes under it.
  -->
  <div
    class="xray-float flex w-fit max-w-full items-center gap-x-3 gap-y-2 self-start px-3.5 py-2 max-[480px]:w-full max-[480px]:flex-col max-[480px]:items-stretch"
    data-xray-from-repair
  >
    <span class="flex min-w-0 items-center gap-3">
      <span class="xray-look-icon" data-kind="repair" aria-hidden="true">
        <UIcon
          :name="lookIcon({ kind: 'repair', spook: repair.spook })"
          class="size-3.5"
        />
      </span>
      <span
        class="min-w-0 text-sm wrap-anywhere text-(--xray-text)"
        data-xray-from-repair-title
      >
        {{ t("xray.from_repair.came_from", { title }) }}
      </span>
    </span>
    <UButton
      v-bind="
        door === 'xray'
          ? { href: outside, external: true, onClick: goOutside }
          : { to: { path: '/repairs/findings', query } }
      "
      icon="i-mdi-arrow-left"
      color="neutral"
      variant="outline"
      size="sm"
      class="shrink-0 self-start"
      :label="t('xray.from_repair.back')"
      data-xray-from-repair-back
    />
  </div>
</template>
