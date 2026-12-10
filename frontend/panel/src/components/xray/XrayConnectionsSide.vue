<script setup lang="ts">
/**
 * Beside the Connections lens: how the home talks, in words. Per network,
 * how many devices and how many weak, with the age of its oldest reading.
 * Then the routes of each Zigbee2MQTT, and the button that asks for them
 * (beside the list, the list shows them after its rows).
 * Then what part of the home has to say, like a room's ways in and out.
 * Then what I cannot see: a hub that keeps its own network, a network I
 * could not read, one that tells how well, not which way.
 *
 * Beside the whole home, a network's weak ones are a button: it picks that
 * network, and the side lists its weak links, each a link to its device.
 */
import { computed, nextTick, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import {
  useXrayZigbee2MqttRoutes,
  type XrayZigbee2MqttRoutesFollow,
} from "../../composables/xray-zigbee2mqtt-routes";
import { useHass } from "../../hass";
import type { Icon } from "../../spook-icons";
import type { Connections, Protocol } from "../../xray-connections";
import { WAY_ICONS } from "../../xray-connections-icons";
import {
  ageSentence,
  protocolName,
  weakDetail,
  weakSentence,
} from "../../xray-connections-words";
import { focusPath } from "../../xray-focus";
import { problemSentence } from "../../xray-route-words";
import SpookGhost from "../SpookGhost.vue";
import XrayZigbee2MqttRoutes from "./XrayZigbee2MqttRoutes.vue";
import type { SideWords } from "./xray-side-words";

const props = defineProps<{
  connections: Connections;
  /** Beside the list: no networks to pick there. */
  inList?: boolean;
  /** For part of the home, like a floor: its own words over the rest. */
  words?: SideWords;
  /** The list's own, which shows the routes after its rows, not here. */
  routes?: XrayZigbee2MqttRoutesFollow;
  /** Beside the whole home: a network's weak ones are a button. */
  picksWeak?: boolean;
  /** The network whose weak links the side lists, picked with that button. */
  weakOf?: Protocol;
}>();
const emit = defineEmits<{ weak: [network: Protocol]; all: [] }>();
const t = useStrings();
const hass = useHass();
const now = useNow();
const route = useRoute();

const language = computed(() => hass.value.language || "en");
// Once, when set up: the list hands its own, so nothing is fetched twice.
const routes = props.routes ?? useXrayZigbee2MqttRoutes();
/** A Zigbee2MQTT without routes yet, that the person may ask. */
const mayAskRoutes = computed(
  () =>
    routes.mayAsk.value &&
    routes.networks.value.some((network) => network.taken === null),
);

const weakDevices = computed(() =>
  props.connections.protocols.reduce((sum, each) => sum + each.weak, 0),
);

// A network without a device has no row: nothing of it to count. One I
// could not read still says so under what I cannot see.
const rows = computed(() =>
  props.connections.protocols
    .filter((summary) => summary.devices > 0)
    .map((summary) => ({
      ...summary,
      name: protocolName(summary.protocol, t),
      age: ageSentence(summary.measured, language.value, now.value, t),
      // Strength in words: weak ones counted, never "fine" without a reading.
      // A cable has no strength: nothing to count, and nothing missing.
      tail:
        summary.protocol === "wired"
          ? t("xray.focus.route.strength.cable")
          : summary.weak > 0
            ? t("xray.connections.side.weak", { count: summary.weak })
            : summary.rated === 0
              ? t("xray.focus.route.strength.unknown")
              : t("xray.connections.side.none_weak"),
    })),
);

// A device is counted by the network it is drawn on, a weak link by the
// network it runs over. A count without a link of its own would open an
// empty list: no button then, the count in words.
const weakNetworks = computed(
  () => new Set(props.connections.weak.map((way) => way.protocol)),
);

const weakRows = computed(() =>
  props.connections.weak
    .filter((way) => way.protocol === props.weakOf)
    .map((way) => ({
      way,
      sentence: weakSentence(way, t),
      detail: weakDetail(way, language.value, now.value, t),
    })),
);

// The button pressed goes away with what it showed: the focus goes on to
// what is there now, never lost to the page. Back to all networks, it
// returns to the network's weak ones. A weak link that turned strong
// takes its row along: the next weak one gets it. When that is gone too,
// like the last weak link turned strong, the side's title holds it. Only
// ever a focus the side had: one on the page stays there.
const aside = useTemplateRef<HTMLElement>("aside");
watch(
  [() => props.weakOf, () => weakRows.value.map((row) => row.way.key).join()],
  async ([shown], [before]) => {
    // Before the side is drawn again: what goes still has the focus.
    const held =
      shown === before
        ? document.activeElement?.closest("[data-xray-weak-row]") != null
        : (aside.value?.contains(document.activeElement) ?? false);
    if (!held) {
      return;
    }
    await nextTick();
    const lost =
      document.activeElement === null ||
      document.activeElement === document.body;
    if (!lost) {
      return;
    }
    const target =
      shown === undefined
        ? `[data-xray-show-weak="${before}"]`
        : shown === before
          ? "[data-xray-weak-row] a"
          : "[data-xray-all-networks]";
    (
      aside.value?.querySelector<HTMLElement>(target) ??
      aside.value?.querySelector<HTMLElement>("[data-xray-all-networks]") ??
      aside.value?.querySelector<HTMLElement>("[data-xray-side-title]")
    )?.focus();
  },
);

// A network's weak ones that turned strong take their button along. Had
// that button the focus, the side's title holds it now.
watch(
  () =>
    rows.value
      .filter((row) => row.weak > 0 && weakNetworks.value.has(row.protocol))
      .map((row) => row.protocol)
      .join(),
  async () => {
    // Before the side is drawn again: the button going still has the focus.
    const button = document.activeElement?.closest<HTMLElement>(
      "[data-xray-show-weak]",
    );
    if (!button || !aside.value?.contains(button)) {
      return;
    }
    await nextTick();
    if (!button.isConnected) {
      aside.value
        ?.querySelector<HTMLElement>("[data-xray-side-title]")
        ?.focus();
    }
  },
);

interface Unseen {
  key: string;
  icon: Icon;
  title: string;
  text: string;
}

const unseen = computed((): Unseen[] => {
  const said: Unseen[] = [];
  for (const summary of props.connections.protocols) {
    for (const source of summary.problems) {
      said.push({
        key: `problem:${source.entry_id}`,
        icon: WAY_ICONS[summary.protocol],
        title: t("xray.connections.side.not_read", { network: source.title }),
        text: problemSentence(source, t),
      });
    }
  }
  for (const hub of props.connections.hidden) {
    said.push({
      key: `hub:${hub.id}`,
      icon: WAY_ICONS.hub,
      title: t("xray.connections.side.hub", { hub: hub.name }),
      text: t("xray.connections.side.hub_text", { count: hub.devices }),
    });
  }
  for (const bridge of props.connections.reachOnly) {
    said.push({
      key: `reach_only:${bridge.entry_id}`,
      icon: WAY_ICONS.hub,
      title: t("xray.connections.side.reach_only", { network: bridge.title }),
      text: t("xray.connections.side.reach_only_text", {
        count: bridge.devices.length,
      }),
    });
  }
  if (props.connections.listenOnly.length > 0) {
    // How RTS works, never a problem: said as plainly as a fact.
    said.push({
      key: "listen_only",
      icon: WAY_ICONS.hub,
      title: t("xray.connections.side.listen_only", {
        count: props.connections.listenOnly.length,
      }),
      text: t("xray.connections.side.listen_only_text"),
    });
  }
  for (const summary of props.connections.protocols) {
    // Only a network that gave numbers gives how well without routes: one
    // that could not be read gave nothing, and says so above, and a bridge
    // that only says whether it reaches a device says so in its own note.
    // The ghost may have said it for all of them already.
    if (
      props.words?.waysUnsaid ||
      summary.devices === 0 ||
      summary.routes ||
      !summary.heard
    ) {
      continue;
    }
    const network = protocolName(summary.protocol, t);
    // Bluetooth and io-homecontrol have no mesh at all: their own note.
    const own =
      summary.protocol === "bluetooth" || summary.protocol === "io_homecontrol";
    said.push({
      key: `no_routes:${summary.protocol}`,
      icon: WAY_ICONS[summary.protocol],
      title: own
        ? t(`xray.connections.side.${summary.protocol}`)
        : t("xray.connections.side.no_routes", { network }),
      text: own
        ? t(`xray.connections.side.${summary.protocol}_text`)
        : summary.protocol === "zigbee" && mayAskRoutes.value
          ? t("xray.connections.side.no_routes_text_ask")
          : t("xray.connections.side.no_routes_text"),
    });
  }
  const unread = [...props.connections.devices.values()].filter(
    (device) => device.way === "unread",
  ).length;
  if (unread > 0) {
    said.push({
      key: "unread",
      icon: WAY_ICONS.unread,
      title: t("xray.connections.side.unread", { count: unread }),
      text: t("xray.connections.side.unread_text"),
    });
  }
  return said;
});
</script>

<template>
  <aside
    ref="aside"
    class="flex flex-col gap-6 p-5 sm:p-6"
    data-xray-connections-side
  >
    <div>
      <h2
        class="font-display text-2xl font-bold tracking-tight text-highlighted"
        tabindex="-1"
        data-xray-side-title
      >
        {{ words?.title ?? t("xray.connections.side.title") }}
      </h2>
      <p class="mt-1 text-[13.5px] text-muted">
        {{
          words?.lead ??
          t("xray.connections.side.lead", {
            devices: connections.devices.size,
            networks: rows.length,
          })
        }}
      </p>
    </div>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">
        {{
          words?.say ??
          (weakDevices > 0
            ? t("xray.connections.side.say_weak", { count: weakDevices })
            : t("xray.connections.side.say"))
        }}
      </p>
    </div>

    <section v-if="weakOf !== undefined" :data-xray-weak-of="weakOf">
      <UButton
        icon="i-mdi-arrow-left"
        color="neutral"
        variant="outline"
        size="sm"
        :label="t('xray.connections.side.all_networks')"
        data-xray-all-networks
        @click="emit('all')"
      />
      <h3
        class="mt-4 mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{
          t("xray.connections.side.weak_of", {
            network: protocolName(weakOf, t),
            count: weakRows.length,
          })
        }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in weakRows"
          :key="row.way.key"
          :data-way="row.way.protocol"
          :data-xray-weak-row="row.way.device.id"
        >
          <RouterLink
            :to="{
              path: focusPath(row.way.device.id),
              query: keptQuery(route.query),
            }"
            class="-mx-2 block rounded-md px-2 py-2.5 text-[13px] leading-snug hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary"
          >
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
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-else-if="rows.length > 0">
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.connections.side.per_network") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in rows"
          :key="row.protocol"
          class="flex items-start gap-2.5 py-2.5 text-[13px]"
          :data-way="row.protocol"
          :data-xray-network="row.protocol"
        >
          <UIcon
            :name="WAY_ICONS[row.protocol]"
            class="mt-0.5 size-4.5 shrink-0 text-(--xray-way)"
          />
          <span class="min-w-0 flex-1 leading-snug">
            <span class="font-semibold text-highlighted">{{ row.name }}</span>
            <span class="ms-1.5 text-muted">
              {{ t("xray.connections.side.devices", { count: row.devices }) }}
            </span>
            <span class="block text-[12px] text-dimmed">{{ row.age }}</span>
          </span>
          <UButton
            v-if="
              picksWeak &&
              row.weak > 0 &&
              row.protocol !== 'wired' &&
              weakNetworks.has(row.protocol)
            "
            class="-my-1 shrink-0 rounded-full text-[12px] font-semibold"
            color="warning"
            variant="outline"
            size="xs"
            trailing-icon="i-mdi-chevron-right"
            :aria-label="
              t('xray.connections.side.show_weak', {
                network: row.name,
                count: row.weak,
              })
            "
            :data-xray-show-weak="row.protocol"
            @click="emit('weak', row.protocol)"
          >
            {{ row.tail }}
          </UButton>
          <span
            v-else
            class="shrink-0 text-[12px]"
            :class="row.weak > 0 ? 'font-semibold text-warning' : 'text-dimmed'"
          >
            {{ row.tail }}
          </span>
        </li>
      </ul>
    </section>

    <XrayZigbee2MqttRoutes v-if="!inList" :routes="routes" />

    <!-- Part of the home, like a room: its own rows, after the networks. -->
    <slot />

    <section v-if="unseen.length > 0">
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.connections.side.cannot_see") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in unseen"
          :key="row.key"
          class="flex items-start gap-3 py-3"
          :data-xray-unseen="row.key"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
          >
            <UIcon :name="row.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ row.title }}
            </strong>
            <span class="text-muted">{{ row.text }}</span>
          </span>
        </li>
      </ul>
    </section>

    <p
      v-if="!inList"
      class="rounded-xl border border-dashed border-accented px-4 py-3 text-[12px] leading-snug text-dimmed"
    >
      <strong class="font-semibold text-muted">
        {{ t("xray.connections.side.pick") }}
      </strong>
      {{ t("xray.connections.side.pick_text") }}
    </p>
  </aside>
</template>
