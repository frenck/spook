<script setup lang="ts">
/**
 * Beside the list of No room yet: what is good to know about it. What is
 * not on the list and why, the way the backend places a device, and the
 * way to the areas in Home Assistant.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { AREAS_PATH, type NoRoomRow } from "../../xray-no-room";
import SpookGhost from "../SpookGhost.vue";

const props = defineProps<{ rows: NoRoomRow[] }>();
const t = useStrings();
const hass = useHass();

const off = computed(() => props.rows.filter((row) => row.off));

interface Known {
  key: string;
  icon: string;
  title: string;
  text: string;
}

const goodToKnow = computed((): Known[] => {
  const known: Known[] = [
    {
      key: "twins",
      icon: "i-mdi-content-duplicate",
      title: t("xray.no_room.twins_title"),
      text: t("xray.no_room.twins_text"),
    },
    {
      key: "parts",
      icon: "i-mdi-source-branch",
      title: t("xray.no_room.parts_title"),
      text: t("xray.no_room.parts_text"),
    },
  ];

  const [one] = off.value;
  if (one) {
    known.push({
      key: "off",
      icon: "i-mdi-power-plug-off-outline",
      title: t("xray.no_room.off"),
      text:
        off.value.length === 1
          ? t("xray.no_room.off_one", { device: one.name })
          : t("xray.no_room.off_many", { count: off.value.length }),
    });
  }
  return known;
});

const openAreas = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(AREAS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-no-room-side>
    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">
        <strong class="block font-semibold text-highlighted">
          {{ t("xray.no_room.side_title") }}
        </strong>
        {{ t("xray.no_room.side_text") }}
      </p>
    </div>

    <section>
      <h3
        class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.no_room.good_to_know") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="item in goodToKnow"
          :key="item.key"
          class="flex items-start gap-3 py-3"
          :data-xray-known="item.key"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
          >
            <UIcon :name="item.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ item.title }}
            </strong>
            <span class="text-muted">{{ item.text }}</span>
          </span>
        </li>
      </ul>
    </section>

    <div>
      <UButton
        :href="AREAS_PATH"
        external
        color="neutral"
        variant="outline"
        icon="i-mdi-open-in-new"
        :label="t('xray.no_room.open_areas')"
        @click="openAreas"
      />
    </div>
  </aside>
</template>
