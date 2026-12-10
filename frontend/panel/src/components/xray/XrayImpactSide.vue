<script setup lang="ts">
/**
 * Beside one device under the What uses it lens, in words: its name and
 * where it is, what uses it kind by kind, what I am sure of, and what I
 * could not read in this home. That last part is about the whole home,
 * never this device: it says so.
 *
 * Found nowhere is said on its own, plain: not the same as unused. Nothing
 * here leads to removing anything. The way home and the device's page are
 * always at the foot, wherever there is something to say or not.
 */
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import type { ImpactReading } from "../../xray-impact";
import { deviceGhostSentence } from "../../xray-impact-words";
import { kindName, kindsIn } from "../../xray-uses-words";
import SpookGhost from "../SpookGhost.vue";
import XrayUsesDoubts from "./XrayUsesDoubts.vue";

const props = defineProps<{
  reading: ImpactReading;
  name: string;
  /** Where it is, in words. */
  where: string;
  wayHome: RouteLocationRaw;
  /** Its page in Home Assistant, when there is one. */
  devicePage: string | null;
  /** Picked in a room: it closes again, back to the room. */
  closable?: boolean;
}>();
defineEmits<{ close: [] }>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const ghost = computed(() =>
  deviceGhostSentence(props.reading, language.value, t),
);
const kinds = computed(() => kindsIn(props.reading.kinds));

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
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-impact-side>
    <header class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <h2
          class="font-display text-2xl font-bold break-words text-highlighted"
        >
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
        data-xray-impact-close
        @click="$emit('close')"
      />
    </header>
    <slot name="head" />

    <!-- Found nowhere stands alone here: no button, no link, no warning. -->
    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-impact-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <ul v-if="kinds.length > 0" class="grid grid-cols-3 gap-2">
      <li
        v-for="item in kinds"
        :key="item.kind"
        class="rounded-xl border border-default p-3"
        :data-xray-impact-kind="item.kind"
      >
        <span
          class="block font-display text-2xl leading-none font-bold text-highlighted"
        >
          {{ item.count }}
        </span>
        <span class="mt-1.5 block text-[12px] text-muted">
          {{ kindName(item.kind, t) }}
        </span>
      </li>
    </ul>

    <section v-if="reading.places > 0" data-xray-impact-sure>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.device.sure_title") }}
      </h3>
      <div class="flex items-start gap-3 py-2.5">
        <span
          class="xray-uses-icon grid size-7.5 shrink-0 place-items-center rounded-lg"
          aria-hidden="true"
        >
          <UIcon name="i-mdi-check-circle-outline" class="size-4" />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ t("xray.uses.device.sure", { count: reading.places }) }}
          </strong>
          <span class="text-muted">{{ t("xray.uses.device.sure_text") }}</span>
        </span>
      </div>
    </section>

    <XrayUsesDoubts
      :not-read="reading"
      :title="t('xray.uses.device.home_title')"
      :lead="t('xray.uses.device.home_lead')"
    />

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
