<script setup lang="ts">
/**
 * What one automation or script reaches, as a list: room by room, floor by
 * floor as Home Assistant orders them, every device it touches with what it
 * does with it, and what the house does not draw. Never cut short: the
 * picture says a few names, this has them all.
 *
 * Each device opens that device under What uses it, the view kept.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { deviceIconOf } from "../../xray-area-icons";
import { focusPath } from "../../xray-focus";
import {
  roomsInOrder,
  type PlaceDevice,
  type PlaceReading,
} from "../../xray-place";
import {
  deviceLine,
  looseLine,
  ROLE_ICONS,
  roomSentence,
} from "../../xray-place-words";

const props = defineProps<{
  reading: PlaceReading;
  overview: XrayOverview;
  name: string;
  entityName: (entityId: string) => string;
  /**
   * Entities said beside the page already, like what the repair it was
   * opened from says is gone: not listed again here. Only the rows: the
   * page still names them, so it never says it touches nothing.
   */
  saidElsewhere?: readonly string[];
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const language = computed(() => hass.value.language || "en");

const rooms = computed(() => roomsInOrder(props.reading, props.overview));
const loose = computed(() =>
  props.reading.loose.filter(
    (entity) => !props.saidElsewhere?.includes(entity.entityId),
  ),
);

const toDevice = (row: PlaceDevice) => ({
  path: focusPath(row.device.id),
  query: { ...keptQuery(route.query), lens: "who_uses" },
});

const roomTitle = (shown: (typeof rooms.value)[number]) =>
  shown.name === null
    ? t("xray.uses.hub.no_room")
    : shown.floor === null
      ? shown.name
      : `${shown.name} · ${shown.floor}`;
</script>

<template>
  <div
    class="flex flex-col gap-5"
    role="group"
    :aria-label="t('xray.uses.place.list_label', { name })"
    data-xray-place-list
  >
    <p
      v-if="
        rooms.length === 0 &&
        reading.outside.length === 0 &&
        reading.loose.length === 0
      "
      class="text-[13px] text-(--xray-muted)"
      data-xray-place-nothing
    >
      {{ t("xray.uses.place.say.nothing") }}
    </p>

    <section
      v-for="shown in rooms"
      :key="shown.room.id ?? 'none'"
      :aria-label="roomTitle(shown)"
      :data-xray-place-list-room="shown.room.id ?? 'none'"
    >
      <h3
        class="mb-1 flex items-baseline gap-2 text-[13.5px] font-semibold text-(--xray-highlighted)"
      >
        <span class="min-w-0 flex-1 truncate">{{ roomTitle(shown) }}</span>
        <span class="shrink-0 text-[13px] font-normal text-(--xray-muted)">
          {{
            t("xray.uses.place.share", {
              count: shown.room.devices.length,
              of: shown.room.of,
            })
          }}
        </span>
      </h3>
      <p class="mb-2 text-[13px] text-(--xray-muted)">
        {{ roomSentence(shown.room, language, t) }}
      </p>
      <ul
        class="overflow-hidden rounded-2xl border border-(--xray-border) bg-(--xray-panel) shadow-xs"
      >
        <li
          v-for="row in shown.room.devices"
          :key="row.device.id"
          class="border-t border-(--xray-border) first:border-t-0"
        >
          <RouterLink
            :to="toDevice(row)"
            class="group flex items-center gap-3 px-3.5 py-3"
            :data-xray-place-device="row.device.id"
          >
            <span class="xray-impact-row-icon" aria-hidden="true">
              <UIcon :name="deviceIconOf(row.device)" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 leading-snug">
              <span
                class="block text-[13.5px] font-semibold text-(--xray-highlighted)"
              >
                {{ row.device.name }}
              </span>
              <span class="block text-[13px] text-(--xray-muted)">
                {{ deviceLine(row, t) }}
              </span>
            </span>
            <span class="flex shrink-0 gap-1" aria-hidden="true">
              <UIcon
                v-for="role in row.roles"
                :key="role"
                :name="ROLE_ICONS[role]"
                class="size-4 text-(--xray-dimmed)"
              />
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-(--xray-dimmed) group-hover:text-(--xray-text)"
              aria-hidden="true"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section
      v-if="reading.outside.length > 0 || loose.length > 0"
      :aria-label="t('xray.uses.place.outside_title')"
      data-xray-place-outside
    >
      <h3 class="mb-1 text-[13.5px] font-semibold text-(--xray-highlighted)">
        {{ t("xray.uses.place.outside_title") }}
      </h3>
      <p class="mb-2 text-[13px] text-(--xray-muted)">
        {{ t("xray.uses.place.outside_text") }}
      </p>
      <ul
        class="overflow-hidden rounded-2xl border border-dashed border-(--xray-border) bg-(--xray-panel)"
      >
        <li
          v-for="row in reading.outside"
          :key="row.device.id"
          class="border-t border-(--xray-border) first:border-t-0"
        >
          <RouterLink
            :to="toDevice(row)"
            class="group flex items-center gap-3 px-3.5 py-3"
            :data-xray-place-device="row.device.id"
          >
            <span class="xray-impact-row-icon" aria-hidden="true">
              <UIcon :name="deviceIconOf(row.device)" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 leading-snug">
              <span
                class="block text-[13.5px] font-semibold text-(--xray-highlighted)"
              >
                {{ row.device.name }}
              </span>
              <span class="block text-[13px] text-(--xray-muted)">
                {{ deviceLine(row, t) }}
              </span>
            </span>
          </RouterLink>
        </li>
        <li
          v-for="entity in loose"
          :key="entity.entityId"
          class="flex items-center gap-3 border-t border-(--xray-border) px-3.5 py-3 first:border-t-0"
          :data-xray-place-entity="entity.entityId"
        >
          <span class="xray-impact-row-icon" aria-hidden="true">
            <UIcon :name="entity.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 leading-snug">
            <span
              class="block text-[13.5px] font-semibold text-(--xray-highlighted)"
            >
              {{ entityName(entity.entityId) }}
            </span>
            <span class="block text-[13px] text-(--xray-muted)">
              {{ looseLine(entity, t) }}
            </span>
          </span>
        </li>
      </ul>
    </section>
  </div>
</template>
