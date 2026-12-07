<script setup lang="ts">
/**
 * Beside one room through the Connections lens, in words: what leaves it,
 * what comes in, and what is weak in it. A way out or in is a line of a
 * network that tells routes: how strong, how old when the network says
 * when, and how many lean on it, counted as the picture counts them.
 *
 * Weak here also says a weak word no line comes with, like a Hue Bridge
 * that hears a lamp only one way: the room is where it is weak. What a
 * bridge says that is no weak way in, like a lamp it cannot reach, is said
 * after it, plainly.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { WAY_ICONS } from "../../xray-connections-icons";
import {
  NO_ROOM,
  type RoomConnections,
  type RoomLine,
} from "../../xray-connections-room";
import { ageSentence, weakSentence } from "../../xray-connections-words";
import { focusPath } from "../../xray-focus";
import { strengthWord } from "../../xray-route-words";

const props = defineProps<{ room: RoomConnections }>();
const t = useStrings();
const hass = useHass();
const now = useNow();
const route = useRoute();

const language = computed(() => hass.value.language || "en");

/** Every drawn device by name: this room's and those at a line's far end. */
const names = computed(
  () =>
    new Map(
      props.room.rooms.flatMap((each) =>
        each.devices.map((device) => [device.id, device.name] as const),
      ),
    ),
);
const roomNames = computed(
  () => new Map(props.room.rooms.map((each) => [each.area.id, each.area.name])),
);

/** One end of a line, as a sentence says it: a device elsewhere with its room. */
const endName = (end: RoomLine["from"]): string => {
  if (end.kind === "node") {
    return (end as { name: string }).name;
  }
  if (end.kind === "away") {
    const away = end as { id: string; place: string };
    return t("xray.connections.room.in_room", {
      device: names.value.get(away.id) ?? "",
      room:
        away.place === NO_ROOM
          ? t("xray.corner.title")
          : (roomNames.value.get(away.place) ?? ""),
    });
  }
  return names.value.get((end as { id: string }).id) ?? "";
};

const rowOf = (line: RoomLine, mine: RoomLine["from"]) => {
  // A line from a device, here or elsewhere, counts when it carries
  // another than that device, as on the picture. From a node, only more
  // than one is worth counting.
  const from = line.from;
  const counted =
    line.behind.length > 1 ||
    (from.kind !== "node" &&
      line.behind.some((id) => id !== (from as { id: string }).id));
  return {
    key: line.key,
    protocol: line.protocol,
    device: (mine as { id: string }).id,
    title: t("xray.connections.room.way", {
      from: endName(line.from),
      to: endName(line.to),
    }),
    // Words, then the sentence of its age on a line of its own, as a
    // network beside the picture says it.
    detail: [
      // Worked out from who hears whom, as the device's page says it.
      ...(line.probably ? [t("xray.focus.route.probably")] : []),
      strengthWord(line.strength, t, false, line.protocol),
      ...(counted
        ? [t("xray.connections.floor.lean", { count: line.behind.length })]
        : []),
    ].join(" · "),
    // A reading that never says when gives no age: never "just now".
    age:
      line.measured.at === null
        ? undefined
        : ageSentence(line.measured, language.value, now.value, t),
  };
};

const sections = computed(() =>
  [
    {
      key: "leaves",
      title: t("xray.connections.room.leaves"),
      rows: props.room.leaves.map((line) => rowOf(line, line.from)),
    },
    {
      key: "comes_in",
      title: t("xray.connections.room.comes_in"),
      rows: props.room.comesIn.map((line) => rowOf(line, line.to)),
    },
  ].filter((section) => section.rows.length > 0),
);

/**
 * What a bridge says of a device here that is no weak way in, like a Hue
 * Bridge that cannot reach a lamp. Switched off at the wall looks the same
 * to it: said plainly, never as a warning. One way is weak, said above.
 */
const SAID = {
  issue: "xray.focus.route.reach_issue",
  unreachable: "xray.focus.route.reach_unreachable",
} as const;
const said = computed(() =>
  [...props.room.connections.devices.values()].flatMap((device) => {
    const says = device.says;
    const status = says?.status;
    if (!says || (status !== "issue" && status !== "unreachable")) {
      return [];
    }

    const values = { by: says.by, device: device.name };
    const sentence = t(SAID[status], values);
    // Not of now, as the device's page says it: the last word heard.
    return [
      {
        device,
        sentence: says.last
          ? `${sentence} ${t("xray.focus.route.reach_last", values)}`
          : sentence,
      },
    ];
  }),
);

const weak = computed(() =>
  props.room.connections.weak.map((way) => ({
    way,
    sentence: weakSentence(way, t),
    word: strengthWord(way.strength, t, way.kind === "tried"),
  })),
);

const deviceLink = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(route.query),
});
</script>

<template>
  <section
    v-for="section in sections"
    :key="section.key"
    :data-xray-room-ways="section.key"
  >
    <h3 class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase">
      {{ section.title }}
    </h3>
    <ul class="divide-y divide-default">
      <li v-for="row in section.rows" :key="row.key" :data-way="row.protocol">
        <RouterLink
          :to="deviceLink(row.device)"
          class="group flex items-start gap-3 py-2.5"
          data-xray-room-way
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-(--xray-way)"
          >
            <UIcon :name="WAY_ICONS[row.protocol]" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold break-words text-highlighted">
              {{ row.title }}
            </strong>
            <span class="text-muted" data-words>{{ row.detail }}</span>
            <span v-if="row.age" class="block text-[12px] text-dimmed" data-age>
              {{ row.age }}
            </span>
          </span>
          <UIcon
            name="i-mdi-chevron-right"
            class="mt-1 size-4 shrink-0 text-dimmed group-hover:text-default"
          />
        </RouterLink>
      </li>
    </ul>
  </section>

  <section v-if="weak.length > 0" data-xray-room-ways="weak">
    <h3 class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase">
      {{ t("xray.connections.room.weak") }}
    </h3>
    <ul class="divide-y divide-default">
      <li
        v-for="row in weak"
        :key="row.way.key"
        :data-way="row.way.protocol"
        :data-xray-room-weak="row.way.device.id"
      >
        <RouterLink
          :to="deviceLink(row.way.device.id)"
          class="group flex items-start gap-3 py-2.5"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-(--xray-way)"
          >
            <UIcon :name="WAY_ICONS[row.way.protocol]" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug text-default">
            <template v-for="(part, index) in row.sentence" :key="index">
              <strong v-if="part.name" class="font-semibold text-highlighted">{{
                part.text
              }}</strong><template v-else>{{ part.text }}</template>
            </template>
            <span
              class="ms-1.5 text-[12px] font-semibold"
              :class="
                row.way.strength === 'none' ? 'text-error' : 'text-warning'
              "
            >
              {{ row.word }}
            </span>
          </span>
          <UIcon
            name="i-mdi-chevron-right"
            class="mt-1 size-4 shrink-0 text-dimmed group-hover:text-default"
          />
        </RouterLink>
      </li>
    </ul>
  </section>

  <section v-if="said.length > 0" data-xray-room-ways="said">
    <h3 class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase">
      {{ t("xray.connections.room.said") }}
    </h3>
    <ul class="divide-y divide-default">
      <li
        v-for="row in said"
        :key="row.device.id"
        :data-way="row.device.way"
        :data-xray-room-said="row.device.id"
      >
        <RouterLink
          :to="deviceLink(row.device.id)"
          class="group flex items-start gap-3 py-2.5"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
          >
            <UIcon :name="WAY_ICONS.hub" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug text-default">
            {{ row.sentence }}
          </span>
          <UIcon
            name="i-mdi-chevron-right"
            class="mt-1 size-4 shrink-0 text-dimmed group-hover:text-default"
          />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>
