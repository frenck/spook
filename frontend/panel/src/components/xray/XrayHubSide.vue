<script setup lang="ts">
/**
 * Beside a hub under the What uses it lens, in words: how much of the home
 * talks through it, what goes quiet with it, what is not behind it, what I
 * could not read in this home, and how I count.
 *
 * Not behind it is not "would keep working": a Hue automation may still
 * need a Zigbee button. Nothing here leads to removing anything. The way
 * home and the device's page are always at the foot.
 */
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import type { HubReading } from "../../xray-hub";
import { hubGhostSentence } from "../../xray-hub-words";
import SpookGhost from "../SpookGhost.vue";
import XrayUsesDoubts from "./XrayUsesDoubts.vue";

const props = defineProps<{
  reading: HubReading;
  name: string;
  /** Where it is, in words. */
  where: string;
  /** Its network, like Zigbee. */
  network?: string;
  wayHome: RouteLocationRaw;
  /** Its page in Home Assistant, when there is one. */
  devicePage: string | null;
  /** Picked in a room: it closes again, back to the room. */
  closable?: boolean;
}>();
defineEmits<{ close: [] }>();
const t = useStrings();
const hass = useHass();

const ghost = computed(() => hubGhostSentence(props.reading, props.name, t));

// Every hub and network, never folded into one row: a row that adds hubs
// and networks up could not say which it is.
const elsewhere = computed(() =>
  props.reading.elsewhere.map((each) => ({
    key: each.hub?.id ?? `network:${each.network}`,
    name:
      each.hub?.name ?? each.network ?? t("xray.uses.hub.not_behind_unnamed"),
    devices: each.devices,
    // A hub's name and a network's name read alike: say which it is.
    count: each.hub
      ? "xray.uses.hub.not_behind_hub"
      : "xray.uses.hub.not_behind_network",
  })),
);

const openPage = (event: MouseEvent, path: string) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(path)) {
    event.preventDefault();
  }
};
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-hub-side>
    <header class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <UBadge
          v-if="network"
          :label="network"
          color="neutral"
          variant="outline"
          class="mb-2"
        />
        <h2 class="font-display text-2xl font-bold text-highlighted">
          {{ name }}
        </h2>
        <p class="mt-1 text-sm text-muted">{{ where }}</p>
      </div>
      <UButton
        v-if="closable"
        icon="i-mdi-close"
        color="neutral"
        variant="ghost"
        :aria-label="t('xray.room.side.close', { device: name })"
        data-xray-hub-close
        @click="$emit('close')"
      />
    </header>
    <slot name="head" />

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-hub-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">
        {{ ghost }}
      </p>
    </div>
    <!-- What the page it is on adds to that total; nothing when unused. -->
    <slot name="after-say" />

    <section data-xray-hub-quiet>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.hub.quiet_title") }}
      </h3>
      <div class="flex items-start gap-3 py-2.5">
        <span
          class="xray-uses-icon grid size-7.5 shrink-0 place-items-center rounded-lg"
          aria-hidden="true"
        >
          <UIcon name="i-mdi-access-point-off" class="size-4" />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ t("xray.uses.hub.quiet", { count: reading.behind }) }}
          </strong>
          <span class="text-muted">
            {{ t("xray.uses.hub.quiet_rooms", { count: reading.rooms }) }}
          </span>
        </span>
      </div>
    </section>

    <!-- Not under "Goes quiet with it": these may well not go quiet. -->
    <section v-if="reading.mayFindWay.length > 0" data-xray-hub-may>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.hub.may_side") }}
      </h3>
      <div class="flex items-start gap-3 py-2.5">
        <span
          class="xray-uses-icon grid size-7.5 shrink-0 place-items-center rounded-lg"
          aria-hidden="true"
        >
          <UIcon name="i-mdi-swap-horizontal" class="size-4" />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ t("xray.uses.hub.quiet", { count: reading.mayFindWay.length }) }}
          </strong>
          <span class="text-muted">{{ t("xray.uses.hub.may.text") }}</span>
        </span>
      </div>
    </section>

    <section v-if="elsewhere.length > 0" data-xray-hub-not-behind>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.hub.not_behind_title") }}
      </h3>
      <div
        v-for="each in elsewhere"
        :key="each.key"
        class="flex items-start gap-3 border-b border-default py-2.5 last:border-b-0"
      >
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ each.name }}
          </strong>
          <span class="text-muted">
            {{ t(each.count, { count: each.devices }) }}
          </span>
        </span>
      </div>
    </section>

    <XrayUsesDoubts
      :not-read="reading"
      :title="t('xray.uses.device.home_title')"
      :lead="t('xray.uses.device.home_lead')"
    />

    <p
      class="rounded-xl border border-dashed border-default p-4 text-[12.5px] leading-snug text-muted"
      data-xray-hub-how
    >
      <strong class="font-semibold text-default">
        {{ t("xray.uses.hub.how_title") }}
      </strong>
      {{ t("xray.uses.hub.how", { device: name }) }}
    </p>

    <div class="flex flex-wrap gap-2">
      <UButton
        :to="wayHome"
        icon="i-mdi-sitemap-outline"
        :label="t('xray.uses.device.way_home')"
        data-xray-impact-way-home
      />
      <UButton
        v-if="devicePage"
        :href="devicePage"
        external
        color="neutral"
        variant="outline"
        icon="i-mdi-open-in-new"
        :label="t('xray.uses.device.open_device')"
        data-xray-impact-open-device
        @click="openPage($event, devicePage)"
      />
    </div>
  </aside>
</template>
