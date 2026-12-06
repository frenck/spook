<script setup lang="ts">
/**
 * One automation or script in three parts: what starts it, what it checks,
 * and how much it changes. By names only: the answer has no trigger or
 * action of its own. A part with nothing to name is left out, a time
 * trigger or a template among them: what could not be read is said in
 * What I am not sure of.
 */
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { PlaceReading } from "../../xray-place";
import { changesLine, namesLine } from "../../xray-place-words";

const props = defineProps<{ reading: PlaceReading }>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const parts = computed(() =>
  [
    {
      key: "when",
      title: t("xray.uses.place.when"),
      text: namesLine(props.reading.named.starts, language.value, t),
    },
    {
      key: "and_if",
      title: t("xray.uses.place.and_if"),
      text: namesLine(props.reading.named.checks, language.value, t),
    },
    {
      key: "then",
      title: t("xray.uses.place.then"),
      text:
        props.reading.changes > 0 ? changesLine(props.reading, t) : undefined,
    },
  ].filter((part) => part.text !== undefined),
);
</script>

<template>
  <dl
    v-if="parts.length > 0"
    class="flex flex-col divide-default max-sm:divide-y sm:flex-row sm:divide-x"
    data-xray-place-strip
  >
    <div
      v-for="part in parts"
      :key="part.key"
      class="min-w-0 px-4 py-2.5"
      :data-xray-place-part="part.key"
    >
      <dt
        class="text-[12px] font-bold tracking-[0.09em] text-(--xray-dimmed) uppercase"
      >
        {{ part.title }}
      </dt>
      <dd class="text-[14px] font-medium text-(--xray-highlighted)">
        {{ part.text }}
      </dd>
    </div>
  </dl>
</template>
