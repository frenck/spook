<script setup lang="ts">
/**
 * One room through the Energy lens on a phone: the same groups as the
 * picture, a row per device. No picture to drag on a small screen.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { deviceIconOf } from "../../xray-area-icons";
import type { EnergyDevice, EnergyRoomReading } from "../../xray-energy-room";
import {
  deviceLabel,
  groupName,
  tileWords,
  type AreaName,
} from "../../xray-energy-room-words";
import { focusPath } from "../../xray-focus";

const props = defineProps<{
  reading: EnergyRoomReading;
  areaName: AreaName;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const groups = computed(() => {
  const byId = new Map(
    props.reading.devices.map((device) => [device.tile.id, device]),
  );
  return props.reading.groups.map((group) => ({
    group,
    name: groupName(group, props.areaName, t),
    link:
      group.partOf?.area == null
        ? undefined
        : {
            path: `/xray/area/${encodeURIComponent(group.partOf.area)}`,
            query: keptQuery(route.query),
          },
    devices: group.devices.map((tile) => {
      const device = byId.get(tile.id) as EnergyDevice;
      return {
        device,
        words: tileWords(device, props.reading.when, language.value, t),
        label: deviceLabel(
          device,
          props.reading.when,
          language.value,
          props.areaName,
          t,
        ),
      };
    }),
  }));
});
</script>

<template>
  <div class="flex flex-col gap-5" data-xray-energy-room-rows>
    <section
      v-for="{ group, name, link, devices } in groups"
      :key="group.key"
      :data-xray-group="group.key"
    >
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        <RouterLink v-if="link" :to="link" class="hover:text-default">
          {{ name }}
        </RouterLink>
        <template v-else>{{ name }}</template>
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="{ device, words, label } in devices" :key="device.tile.id">
          <RouterLink
            :to="{
              path: focusPath(device.tile.id),
              query: keptQuery(route.query),
            }"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
            :aria-label="label"
            :data-role="device.role"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg text-muted"
              :class="
                device.role === 'not_counted'
                  ? 'border border-dashed border-accented'
                  : device.role === 'nothing'
                    ? 'text-dimmed'
                    : 'bg-elevated'
              "
              aria-hidden="true"
            >
              <UIcon
                :name="
                  deviceIconOf({
                    kind: device.tile.kind,
                    domain: device.tile.device.domain,
                    icon: device.tile.device.icon,
                  })
                "
                class="size-4"
              />
            </span>
            <span
              class="min-w-0 flex-1 text-[13px] leading-snug"
              aria-hidden="true"
            >
              <strong
                class="block"
                :class="
                  device.role === 'nothing'
                    ? 'font-medium text-muted'
                    : 'font-semibold text-highlighted'
                "
              >
                {{ device.tile.name }}
              </strong>
              <span
                v-if="words.sub"
                :class="device.missing ? 'text-warning' : 'text-dimmed'"
              >
                {{ words.sub }}
              </span>
            </span>
            <span
              v-if="words.value"
              class="shrink-0 font-display text-[15px] font-semibold text-highlighted"
              aria-hidden="true"
            >
              {{ words.value }}
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>
  </div>
</template>
