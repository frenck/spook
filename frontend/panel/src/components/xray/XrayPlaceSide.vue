<script setup lang="ts">
/**
 * Beside one automation or script, in words: how much of what it touches
 * talks through one hub, what leans on each hub if it went away, what it
 * touches outside the house, the scripts it calls, what I am not sure of,
 * and how I read it.
 *
 * Never a forecast: a hub row says what of this place is behind it, in the
 * words of the hub's own page, not what "would not start". Nothing here
 * leads to changing anything: the only ways out are the hub's page, a
 * called script's page, the place in Home Assistant, and its last run.
 */
import type { XrayReachPlace } from "@spook/shared/websocket/xray-reach";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { deviceIconOf } from "../../xray-area-icons";
import { focusPath } from "../../xray-focus";
import { placePath, type PlaceHub, type PlaceReading } from "../../xray-place";
import {
  deviceLine,
  ghostSentence,
  hubLines,
  looseLine,
  unsureSentence,
} from "../../xray-place-words";
import SpookGhost from "../SpookGhost.vue";

const props = defineProps<{
  place: XrayReachPlace;
  reading: PlaceReading;
  hubName: (hub: PlaceHub) => string;
  /** Where Home Assistant shows its last run, when it keeps one. */
  lastRun?: string;
  /**
   * With it, what it touches outside the house is named here: the picture
   * has no room for it. The list names it itself.
   */
  entityName?: (entityId: string) => string;
  /** Entities said beside the page already: not listed again here. */
  saidElsewhere?: readonly string[];
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();

const loose = computed(() =>
  props.reading.loose.filter(
    (entity) => !props.saidElsewhere?.includes(entity.entityId),
  ),
);

const ghost = computed(() => ghostSentence(props.reading, props.hubName, t));

/** A device under What uses it, the view kept. */
const toDevice = (id: string) => ({
  path: focusPath(id),
  query: { ...keptQuery(route.query), lens: "who_uses" },
});

/** A hub's own page under What uses it: If it went away. */
const toHub = (hub: PlaceHub) => ({
  path: focusPath(hub.id),
  query: { ...keptQuery(route.query), lens: "who_uses" },
});

/** A called script's own page, the lens and view kept. */
const toCall = (id: string) => ({
  path: placePath(id),
  query: keptQuery(route.query),
});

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
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-place-side>
    <slot name="head" />

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-place-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <section data-xray-place-hubs>
      <h3
        class="mb-1 text-[12px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.place.hubs_title") }}
      </h3>
      <p v-if="reading.hubs.length === 0" class="py-2.5 text-[13px] text-muted">
        {{ t("xray.uses.place.hubs_none") }}
      </p>
      <RouterLink
        v-for="hub in reading.hubs"
        :key="hub.id"
        :to="toHub(hub)"
        class="group flex items-start gap-3 border-b border-default py-2.5 last:border-b-0"
        :data-xray-place-hub="hub.id"
      >
        <span
          class="xray-uses-icon grid size-7.5 shrink-0 place-items-center rounded-lg"
          aria-hidden="true"
        >
          <UIcon
            :name="
              hub.device ? deviceIconOf(hub.device) : 'i-mdi-router-wireless'
            "
            class="size-4"
          />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ hubName(hub) }}
          </strong>
          <span
            v-for="line in hubLines(hub, t)"
            :key="line"
            class="block text-muted"
          >
            {{ line }}
          </span>
        </span>
        <UIcon
          name="i-mdi-chevron-right"
          class="mt-1 size-4 shrink-0 text-dimmed group-hover:text-default"
          aria-hidden="true"
        />
      </RouterLink>
    </section>

    <section
      v-if="entityName && (reading.outside.length > 0 || loose.length > 0)"
      data-xray-place-side-outside
    >
      <h3
        class="mb-1 text-[12px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.place.outside_title") }}
      </h3>
      <p class="mb-1 text-[13px] text-muted">
        {{ t("xray.uses.place.outside_text") }}
      </p>
      <RouterLink
        v-for="row in reading.outside"
        :key="row.device.id"
        :to="toDevice(row.device.id)"
        class="group flex items-start gap-3 border-b border-default py-2.5 last:border-b-0"
        :data-xray-place-device="row.device.id"
      >
        <UIcon
          :name="deviceIconOf(row.device)"
          class="mt-0.5 size-4 shrink-0 text-muted"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ row.device.name }}
          </strong>
          <span class="block text-muted">{{ deviceLine(row, t) }}</span>
        </span>
        <UIcon
          name="i-mdi-chevron-right"
          class="mt-0.5 size-4 shrink-0 text-dimmed group-hover:text-default"
          aria-hidden="true"
        />
      </RouterLink>
      <p
        v-for="entity in loose"
        :key="entity.entityId"
        class="flex items-start gap-3 border-b border-default py-2.5 text-[13px] leading-snug last:border-b-0"
        :data-xray-place-entity="entity.entityId"
      >
        <UIcon
          name="i-mdi-shape-outline"
          class="mt-0.5 size-4 shrink-0 text-muted"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1">
          <strong class="block font-semibold text-highlighted">
            {{ entityName(entity.entityId) }}
          </strong>
          <span class="block text-muted">{{ looseLine(entity, t) }}</span>
        </span>
      </p>
    </section>

    <section v-if="reading.calls.length > 0" data-xray-place-calls>
      <h3
        class="mb-1 text-[12px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.place.calls_title") }}
      </h3>
      <p class="mb-1 text-[13px] text-muted">
        {{ t("xray.uses.place.calls_text") }}
      </p>
      <template v-for="call in reading.calls" :key="call.id">
        <RouterLink
          v-if="call.known && call.name !== null"
          :to="toCall(call.id)"
          class="group flex items-center gap-3 border-b border-default py-2.5 last:border-b-0"
          :data-xray-place-call="call.id"
        >
          <UIcon
            name="i-mdi-script-text-outline"
            class="size-4 shrink-0 text-muted"
            aria-hidden="true"
          />
          <span
            class="min-w-0 flex-1 text-[13px] font-semibold text-highlighted"
          >
            {{ call.name }}
          </span>
          <UIcon
            name="i-mdi-chevron-right"
            class="size-4 shrink-0 text-dimmed group-hover:text-default"
            aria-hidden="true"
          />
        </RouterLink>
        <p
          v-else
          class="border-b border-default py-2.5 text-[13px] text-muted last:border-b-0"
          :data-xray-place-call-gone="call.id"
        >
          {{ t("xray.uses.place.call_gone", { id: call.id }) }}
        </p>
      </template>
    </section>

    <section v-if="reading.unsure.length > 0" data-xray-place-unsure>
      <h3
        class="mb-1 text-[12px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.place.unsure_title") }}
      </h3>
      <p
        v-for="reason in reading.unsure"
        :key="reason"
        class="border-b border-default py-2.5 text-[13px] leading-snug text-default last:border-b-0"
      >
        {{ unsureSentence(reason, t) }}
      </p>
    </section>

    <p
      class="rounded-xl border border-dashed border-default p-4 text-[12.5px] leading-snug text-muted"
      data-xray-place-how
    >
      <strong class="font-semibold text-default">
        {{ t("xray.uses.place.how_title") }}
      </strong>
      {{ t("xray.uses.place.how") }}
    </p>

    <div class="flex flex-wrap gap-2">
      <UButton
        v-if="place.edit_url"
        :href="place.edit_url"
        external
        icon="i-mdi-open-in-new"
        :label="t(`xray.uses.place.open.${place.kind}`)"
        data-xray-place-open
        @click="openPage($event, place.edit_url)"
      />
      <UButton
        v-if="lastRun"
        :href="lastRun"
        external
        color="neutral"
        variant="outline"
        icon="i-mdi-history"
        :label="t('xray.uses.place.last_run')"
        data-xray-place-last-run
        @click="openPage($event, lastRun)"
      />
    </div>
  </aside>
</template>
