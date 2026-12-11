<script setup lang="ts">
/**
 * Beside the What uses it lens, in words: how many things something uses,
 * the places of the home by kind, the things used the most, and the ones
 * found nowhere. Then what I could not read, or am not sure of, see
 * `XrayUsesDoubts.vue`.
 *
 * On a floor's page the same, for the floor: its numbers each with a label,
 * and the places by kind from the floor's own count. A place can use
 * things on more than one floor, so the floors do not add up to the home,
 * and it says so. What I could not read stays about the whole home.
 *
 * In a room the same, for the room. Its marks are on its devices; what
 * is here without its device has none, as the counts are per device, so
 * how many of those there are has a line of its own, only when there are
 * any. Its things go without the room's name: the page already says it.
 *
 * It only shows. Nothing here leads to removing anything: found nowhere is
 * not the same as unused.
 */
import type { XrayUsageCount } from "@spook/shared/websocket/xray-usage-counts";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { DrawnFloor } from "../../xray";
import { focusPath } from "../../xray-focus";
import type { UsesHome } from "../../xray-uses";
import {
  ghostSentence,
  kindName,
  kindsIn,
  someNames,
  thingSentence,
  thingTitle,
} from "../../xray-uses-words";
import SpookGhost from "../SpookGhost.vue";
import XrayUsesDoubts from "./XrayUsesDoubts.vue";

const props = defineProps<{
  reading: UsesHome;
  /** Beside the list: links open the list there. */
  inList?: boolean;
  /** On a floor's page: the floor, and what uses something on it. */
  floor?: DrawnFloor;
  floorCount?: XrayUsageCount;
  /** In a room: the room, and what uses something in it. */
  area?: { id: string; name: string };
  areaCount?: XrayUsageCount;
  /** In a room: its entities here without their device, which have no mark. */
  loose?: number;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const ghost = computed(() =>
  ghostSentence(
    props.reading,
    t,
    props.area ? "room" : props.floor ? "floor" : "home",
  ),
);
/**
 * A floor or a room: its name, its own count, and the words for it. The
 * whole home has none: its places are the reading's.
 */
const scope = computed(() => {
  if (props.floor) {
    return { key: "floor", name: props.floor.name, count: props.floorCount };
  }
  if (props.area) {
    return { key: "room", name: props.area.name, count: props.areaCount };
  }
  return undefined;
});
// On a floor or in a room, its own places: the reading's are the whole home's.
const kinds = computed(() =>
  kindsIn(scope.value ? (scope.value.count?.kinds ?? {}) : props.reading.kinds),
);
// What a test finds each line of the floor or the room by.
const marked = (line: string) => ({
  [`data-xray-uses-${scope.value?.key}-${line}`]: "",
});
const scopePlaces = computed(() =>
  scope.value?.count ? scope.value.count.direct + scope.value.count.through : 0,
);

const names = (all: readonly string[]) => someNames(all, language.value, t);

const query = computed(() => ({
  view: props.inList ? "list" : "picture",
  lens: "who_uses",
}));
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-uses-side>
    <header v-if="scope">
      <!-- Takes the focus when what had it on the page goes. -->
      <h2
        class="font-display text-2xl font-bold text-highlighted"
        tabindex="-1"
        data-xray-uses-title
      >
        {{ scope.name }}
      </h2>
      <p class="mt-1 text-sm text-muted" data-xray-uses-lead>
        {{ t(`xray.uses.${scope.key}.lead`) }}
      </p>
      <!-- Each number with its label: never a count inside a sentence. -->
      <ul class="mt-3 flex flex-col gap-1 text-sm text-default">
        <li v-bind="marked('used')">
          {{
            t(`xray.uses.${scope.key}.used`, {
              used: reading.used,
              total: reading.devices,
            })
          }}
        </li>
        <li v-bind="marked('nowhere')">
          {{
            t(`xray.uses.${scope.key}.nowhere`, {
              count: reading.nowhere.length,
            })
          }}
        </li>
        <li v-if="reading.behind > 0" v-bind="marked('behind')">
          {{ t("xray.uses.side.nowhere_behind", { count: reading.behind }) }}
        </li>
        <li v-bind="marked('places')">
          {{ t(`xray.uses.${scope.key}.places`, { count: scopePlaces }) }}
        </li>
        <li v-if="loose" data-xray-uses-room-loose>
          {{ t("xray.uses.room.loose", { count: loose }) }}
        </li>
      </ul>
    </header>
    <header v-else>
      <h2 class="font-display text-2xl font-bold text-highlighted">
        {{ t("xray.uses.side.title") }}
      </h2>
      <p class="mt-1 text-sm text-muted" data-xray-uses-lead>
        {{
          t("xray.uses.side.lead", {
            devices: reading.devices,
            used: reading.used,
          })
        }}
      </p>
    </header>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-uses-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <ul v-if="kinds.length > 0" class="grid grid-cols-3 gap-2">
      <li
        v-for="item in kinds"
        :key="item.kind"
        class="rounded-xl border border-default p-3"
        :data-xray-uses-kind="item.kind"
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

    <p v-if="scope" class="text-[12.5px] text-muted" v-bind="marked('apart')">
      {{ t(`xray.uses.${scope.key}.apart`) }}
      <template v-if="loose">
        {{ t("xray.uses.room.apart_loose") }}
      </template>
    </p>

    <section v-if="reading.most.length > 0">
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.side.most_title") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="thing in reading.most"
          :key="thing.device.id"
          data-xray-uses-most
        >
          <RouterLink
            :to="{ path: focusPath(thing.device.id), query }"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              class="xray-uses-icon grid size-7.5 shrink-0 place-items-center rounded-lg"
              aria-hidden="true"
            >
              <UIcon :name="thing.icon" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ area ? thing.device.name : thingTitle(thing, t) }}
              </strong>
              <span class="text-muted">
                {{ thingSentence(thing, language, t) }}
              </span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <!-- Neutral, and no way to remove anything: found nowhere is not unused. -->
    <section v-if="reading.nowhere.length > 0" data-xray-uses-nowhere>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.side.nowhere_title") }}
      </h3>
      <div class="flex items-start gap-3 py-2.5">
        <span
          class="grid size-7.5 shrink-0 place-items-center rounded-lg border border-dashed border-accented text-dimmed"
          aria-hidden="true"
        >
          <UIcon name="i-mdi-help-circle-outline" class="size-4" />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{
              t("xray.uses.side.nowhere_count", {
                count: reading.nowhere.length,
              })
            }}
          </strong>
          <span
            v-if="reading.behind > 0"
            class="block font-semibold text-default"
            data-xray-uses-nowhere-behind
          >
            {{ t("xray.uses.side.nowhere_behind", { count: reading.behind }) }}
          </span>
          <span class="text-muted">
            {{
              t("xray.uses.side.nowhere_names", {
                names: names(reading.nowhere.map((thing) => thing.device.name)),
              })
            }}
            {{ t("xray.uses.side.nowhere_short") }}
          </span>
        </span>
      </div>
    </section>

    <!-- What I could not read is the whole home's, also on a floor or in a room. -->
    <XrayUsesDoubts
      v-if="scope"
      :not-read="reading"
      :title="t('xray.uses.device.home_title')"
      :lead="t(`xray.uses.${scope.key}.home_lead`)"
    />
    <XrayUsesDoubts
      v-else
      :not-read="reading"
      :title="t('xray.uses.side.unsure_title')"
    />

    <slot />

    <p
      class="rounded-xl border border-dashed border-accented px-4 py-3 text-[12px] leading-snug text-dimmed"
    >
      <strong class="font-semibold text-muted">
        {{ t("xray.uses.side.count_title") }}
      </strong>
      {{ t("xray.uses.side.count_text") }}
      {{ t("xray.uses.side.count_behind") }}
    </p>
  </aside>
</template>
