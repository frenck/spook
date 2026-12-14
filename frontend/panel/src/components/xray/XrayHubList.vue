<script setup lang="ts">
/**
 * What leans on a hub, as a list: every place, grouped the way the picture
 * groups them, and every device behind it, by floor and room. Never cut
 * short: the picture draws a few, this has them all.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { Icon } from "../../spook-icons";
import type { HubReading, HubRow } from "../../xray-hub";
import { hubRowSentence } from "../../xray-hub-words";
import type { ImpactGroupKey } from "../../xray-impact";
import { GROUP_ICONS } from "../../xray-impact-words";
import { inListOrder } from "../../xray-list";
import XrayImpactRow from "./XrayImpactRow.vue";

const props = defineProps<{
  reading: HubReading;
  hub: string;
  deviceName: (deviceId: string) => string;
  /** The name of one of the hub's entities, for what names the hub itself. */
  entityName: (entityId: string) => string;
}>();
const t = useStrings();
const hass = useHass();
const language = computed(() => hass.value.language || "en");

interface Section {
  key: string;
  icon: Icon;
  title: string;
  text: string;
  /** The group a row is said under. */
  group: ImpactGroupKey | "reached" | "elsewhere";
  rows: HubRow[];
}

const sections = computed<Section[]>(() => {
  const all: Section[] = props.reading.groups.map((group) => ({
    key: group.key,
    icon: GROUP_ICONS[group.key],
    title: t(`xray.uses.hub.groups.${group.key}.title`, {
      count: group.rows.length,
    }),
    text: t(`xray.uses.hub.groups.${group.key}.text`),
    group: group.key,
    rows: group.rows,
  }));
  if (props.reading.reached.length > 0) {
    all.push({
      key: "reached",
      icon: "i-mdi-floor-plan",
      title: t("xray.uses.hub.reached.title", {
        count: props.reading.reached.length,
      }),
      text: t("xray.uses.hub.reached.text"),
      group: "reached",
      rows: props.reading.reached,
    });
  }
  if (props.reading.mayFindWayPlaces.length > 0) {
    all.push({
      key: "may",
      icon: "i-mdi-swap-horizontal",
      title: t("xray.uses.hub.may.title", {
        count: props.reading.mayFindWayPlaces.length,
      }),
      text: t("xray.uses.hub.may.text"),
      group: "elsewhere",
      rows: props.reading.mayFindWayPlaces,
    });
  }
  if (props.reading.hubOnly.length > 0) {
    all.unshift({
      key: "hub_only",
      icon: "i-mdi-router-wireless",
      title: t("xray.uses.hub.hub_only.title", {
        device: props.hub,
        count: props.reading.hubOnly.length,
      }),
      text: t("xray.uses.hub.hub_only.text"),
      group: "names",
      rows: props.reading.hubOnly.map((each) => ({
        ...each,
        namesHub: true,
      })),
    });
  }
  return all;
});

/** What a row says. What names the hub itself is said like on the device page. */
const line = (row: HubRow, section: Section) =>
  section.key === "hub_only"
    ? undefined
    : hubRowSentence(
        row,
        section.group,
        props.hub,
        props.deviceName,
        language.value,
        t,
      );

/** The group a row is said under: its own, for what names the hub itself. */
const rowGroup = (row: HubRow, section: Section): ImpactGroupKey =>
  section.key === "hub_only"
    ? (row.group ?? "names")
    : section.group === "names"
      ? "names"
      : "starts";

const floorName = (floor: HubReading["floors"][number]) =>
  floor.name ??
  (floor.rooms.some((room) => room.id === null)
    ? t("xray.uses.hub.no_room")
    : t("xray.uses.hub.no_floor"));
</script>

<template>
  <div
    class="flex flex-col gap-6"
    :aria-label="t('xray.uses.hub.list_label', { device: hub })"
    role="group"
    data-xray-hub-list
  >
    <p
      v-if="sections.length === 0"
      class="text-[13px] text-(--xray-muted)"
      data-xray-hub-nothing
    >
      {{ t("xray.uses.hub.nothing") }}
    </p>

    <section
      v-for="section in sections"
      :key="section.key"
      :aria-label="section.title"
      :data-xray-hub-section="section.key"
    >
      <h3
        class="mb-1 flex items-center gap-2 text-[13px] font-semibold text-(--xray-highlighted)"
      >
        <UIcon :name="section.icon" class="size-4 text-(--xray-dimmed)" />
        {{ section.title }}
      </h3>
      <p class="mb-2 text-[12px] text-(--xray-muted)">{{ section.text }}</p>
      <ul
        class="overflow-hidden rounded-2xl border border-(--xray-border) bg-(--xray-panel) shadow-xs"
        :class="{
          'border-dashed': section.key === 'reached' || section.key === 'may',
        }"
      >
        <li
          v-for="row in section.rows"
          :key="`${row.kind}:${row.place.id}`"
          class="border-t border-(--xray-border) px-3.5 py-3 first:border-t-0"
        >
          <XrayImpactRow
            :row="row"
            :group="rowGroup(row, section)"
            :entity-name="entityName"
            :line="line(row, section)"
          />
        </li>
      </ul>
    </section>

    <section
      :aria-label="t('xray.uses.hub.behind_title', { count: reading.behind })"
      data-xray-hub-devices
    >
      <h3 class="mb-1 text-[13px] font-semibold text-(--xray-highlighted)">
        {{ t("xray.uses.hub.behind_title", { count: reading.behind }) }}
      </h3>
      <p class="mb-2 text-[12px] text-(--xray-muted)">
        {{ t("xray.uses.hub.behind_text", { device: hub }) }}
      </p>
      <div
        v-for="floor in inListOrder(reading.floors)"
        :key="floor.id ?? floorName(floor)"
        class="mb-3"
      >
        <p class="mb-1 text-[12px] font-semibold text-(--xray-text)">
          {{
            t("xray.uses.hub.floor_line", {
              floor: floorName(floor),
              count: floor.devices,
            })
          }}
        </p>
        <ul class="flex flex-col gap-0.5 text-[13px] text-(--xray-text)">
          <template v-for="room in floor.rooms" :key="room.id ?? 'none'">
            <li
              v-for="device in room.devices"
              :key="device.id"
              :data-xray-hub-device="device.id"
            >
              {{ device.name }}
              <span v-if="room.name" class="text-(--xray-muted)">
                · {{ room.name }}
              </span>
            </li>
          </template>
        </ul>
      </div>
    </section>

    <section
      v-if="reading.mayFindWay.length > 0"
      :aria-label="
        t('xray.uses.hub.may.title', { count: reading.mayFindWay.length })
      "
      data-xray-hub-may-devices
    >
      <h3 class="mb-1 text-[13px] font-semibold text-(--xray-highlighted)">
        {{ t("xray.uses.hub.may.title", { count: reading.mayFindWay.length }) }}
      </h3>
      <ul class="flex flex-col gap-0.5 text-[13px] text-(--xray-text)">
        <li
          v-for="device in reading.mayFindWay"
          :key="device.id"
          :data-xray-hub-device="device.id"
        >
          {{ device.name }}
        </li>
      </ul>
    </section>
  </div>
</template>
