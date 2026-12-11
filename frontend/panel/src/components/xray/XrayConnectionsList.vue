<script setup lang="ts">
/**
 * The Connections lens as a list: the weak ways in first, because they are
 * the ones that drop out, each with how strong in words and how old. Then
 * how the home talks, per network, as beside the picture. For a phone, a
 * screen reader, or anyone who would rather read.
 *
 * A row is a link to the device's own page, where its whole way home is.
 * The routes of each Zigbee2MQTT come after both lists, not beside them: on
 * a phone the side comes first, and the button there pushed the weak ways in
 * out of sight.
 */
import { computed } from "vue";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { useXrayZigbee2MqttRoutes } from "../../composables/xray-zigbee2mqtt-routes";
import { useHass } from "../../hass";
import { deviceIconOf } from "../../xray-area-icons";
import type { Connections } from "../../xray-connections";
import { WAY_ICONS } from "../../xray-connections-icons";
import { weakDetail, weakSentence } from "../../xray-connections-words";
import { focusPath } from "../../xray-focus";
import { strengthWord } from "../../xray-route-words";
import XrayConnectionsSide from "./XrayConnectionsSide.vue";
import XrayZigbee2MqttRoutes from "./XrayZigbee2MqttRoutes.vue";
import type { SideWords } from "./xray-side-words";

const props = defineProps<{
  connections: Connections;
  /** For part of the home, like a floor: its own words beside the list. */
  words?: SideWords;
}>();
const t = useStrings();
const hass = useHass();
const now = useNow();

const language = computed(() => hass.value.language || "en");
const routes = useXrayZigbee2MqttRoutes();

const rows = computed(() =>
  props.connections.weak.map((way) => {
    const device = props.connections.devices.get(way.device.id);
    return {
      way,
      icon: device ? deviceIconOf(device) : "i-mdi-devices",
      sentence: weakSentence(way, t),
      detail: weakDetail(way, language.value, now.value, t),
      word: strengthWord(way.strength, t, way.kind === "tried"),
    };
  }),
);

/**
 * Where Wi-Fi and cable pass others on: an access point, a switch, a
 * router. Each with how many clients Home Assistant has no device for.
 */
const passing = computed(() =>
  [...props.connections.devices.values()]
    .filter((device) => device.routerRelay)
    .sort((first, second) => first.name.localeCompare(second.name))
    .map((device) => ({ device, icon: deviceIconOf(device) })),
);
</script>

<template>
  <div class="mx-auto w-full max-w-300 px-3 pt-4 pb-14 sm:px-8 sm:pt-6">
    <div class="mb-4 sm:mb-6">
      <slot name="bar" />
    </div>

    <div class="flex flex-col gap-6 lg:flex-row lg:items-start">
      <section
        class="order-2 min-w-0 flex-1 lg:order-1"
        aria-labelledby="xray-weak-title"
        data-xray-weak
      >
        <h2
          id="xray-weak-title"
          class="mb-2 flex flex-wrap items-baseline gap-x-2.5 font-display text-lg font-bold tracking-tight text-highlighted"
        >
          {{ t("xray.connections.weak.title") }}
          <small class="font-sans text-[12.5px] font-medium text-dimmed">
            {{
              rows.length > 0
                ? t("xray.connections.weak.intro", { count: rows.length })
                : t("xray.connections.weak.none")
            }}
          </small>
        </h2>

        <ul
          v-if="rows.length > 0"
          class="overflow-hidden rounded-2xl border border-default bg-default shadow-xs"
        >
          <li
            v-for="row in rows"
            :key="row.way.key"
            class="border-t border-default first:border-t-0"
            :data-xray-weak-row="row.way.device.id"
          >
            <RouterLink
              :to="{
                path: focusPath(row.way.device.id),
                query: { view: 'list', lens: 'connections' },
              }"
              class="group flex items-center gap-3 px-3.5 py-2.5 hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            >
              <span
                class="relative grid size-8.5 shrink-0 place-items-center rounded-[10px] border border-accented bg-muted text-default"
                :data-way="row.way.protocol"
                aria-hidden="true"
              >
                <UIcon :name="row.icon" class="size-4.5" />
                <span
                  class="absolute -right-1.25 -bottom-1.25 grid size-3.75 place-items-center rounded-full border-[1.5px] border-(--xray-way) bg-default text-(--xray-way)"
                >
                  <UIcon :name="WAY_ICONS[row.way.protocol]" class="size-2.5" />
                </span>
              </span>
              <span class="min-w-0 flex-1 text-[13.5px] leading-snug">
                <span class="block text-default">
                  <template v-for="(part, index) in row.sentence" :key="index">
                    <strong
                      v-if="part.name"
                      class="font-semibold text-highlighted"
                      >{{ part.text }}</strong><template v-else>{{
                      part.text
                    }}</template>
                  </template>
                </span>
                <small class="block text-[12px] text-dimmed">
                  {{ row.detail }}
                </small>
              </span>
              <span
                class="inline-flex h-6 shrink-0 items-center gap-1.25 rounded-full border-[1.5px] border-dashed px-2.25 text-xs font-semibold whitespace-nowrap"
                :class="
                  row.way.strength === 'none'
                    ? 'border-error text-error'
                    : 'border-warning text-warning'
                "
              >
                <UIcon name="i-mdi-signal-cellular-1" class="size-3.5" />
                {{ row.word }}
              </span>
              <UIcon
                name="i-mdi-chevron-right"
                class="size-4 shrink-0 text-dimmed group-hover:text-default"
              />
            </RouterLink>
          </li>
        </ul>

        <template v-if="passing.length > 0">
          <h2
            id="xray-passing-title"
            class="mt-6 mb-2 font-display text-lg font-bold tracking-tight text-highlighted"
          >
            {{ t("xray.connections.network.passing_title") }}
          </h2>
          <ul
            class="overflow-hidden rounded-2xl border border-default bg-default shadow-xs"
            aria-labelledby="xray-passing-title"
          >
            <li
              v-for="row in passing"
              :key="row.device.id"
              class="border-t border-default first:border-t-0"
              :data-xray-passing-row="row.device.id"
            >
              <RouterLink
                :to="{
                  path: focusPath(row.device.id),
                  query: { view: 'list', lens: 'connections' },
                }"
                class="group flex items-center gap-3 px-3.5 py-2.5 hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <span
                  class="relative grid size-8.5 shrink-0 place-items-center rounded-[10px] border border-accented bg-muted text-default"
                  :data-way="row.device.way"
                  aria-hidden="true"
                >
                  <UIcon :name="row.icon" class="size-4.5" />
                  <span
                    class="absolute -right-1.25 -bottom-1.25 grid size-3.75 place-items-center rounded-full border-[1.5px] border-(--xray-way) bg-default text-(--xray-way)"
                  >
                    <UIcon :name="WAY_ICONS[row.device.way]" class="size-2.5" />
                  </span>
                </span>
                <span
                  class="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug text-highlighted"
                >
                  {{ row.device.name }}
                </span>
                <span
                  v-if="row.device.others"
                  class="inline-flex h-6 shrink-0 items-center gap-1.25 rounded-full border border-default px-2.25 text-xs font-semibold whitespace-nowrap text-default"
                  :aria-label="
                    t('xray.connections.network.others_label', {
                      count: row.device.others,
                    })
                  "
                >
                  <UIcon name="i-mdi-devices" class="size-3.5" />
                  {{
                    t("xray.connections.network.others", {
                      count: row.device.others,
                    })
                  }}
                </span>
                <UIcon
                  name="i-mdi-chevron-right"
                  class="size-4 shrink-0 text-dimmed group-hover:text-default"
                />
              </RouterLink>
            </li>
          </ul>
        </template>

        <div
          v-if="
            routes.networks.value.length > 0 ||
            (routes.failed.value && routes.lastNetworks.value.length > 0)
          "
          class="mt-6 rounded-2xl border border-default bg-default px-3.5 pt-3 pb-1 shadow-xs"
        >
          <XrayZigbee2MqttRoutes :routes="routes" />
        </div>
      </section>

      <XrayConnectionsSide
        class="order-1 rounded-2xl border border-default bg-default lg:order-2 lg:w-85 lg:shrink-0"
        :connections="connections"
        :words="words"
        :routes="routes"
        in-list
      >
        <slot name="side" />
      </XrayConnectionsSide>
    </div>
  </div>
</template>
