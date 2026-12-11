<script setup lang="ts">
/**
 * What the lines of the Problems lens mean: why a device wants a look, a
 * repair of Spook's and one of another integration, each by its icon and
 * a word. In a room, what is faded is fine; on the whole home, a faded room.
 * Under a filter a faded room may have other problems, so it says less.
 */
import { useStrings } from "../../composables/strings";
import { lookIcon, type LookKind } from "../../xray-problems";

defineProps<{
  room?: boolean;
  /** A filter is on: faded is what it does not show. */
  filtered?: boolean;
}>();
const t = useStrings();

const ITEMS: { kind: LookKind; spook: boolean; key: string }[] = [
  { kind: "unreachable", spook: false, key: "unreachable" },
  { kind: "low", spook: false, key: "low" },
  { kind: "repair", spook: true, key: "spook_repair" },
  { kind: "repair", spook: false, key: "repair" },
];
</script>

<template>
  <ul
    class="xray-float flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-2.5 max-sm:py-2 max-sm:text-xs font-semibold text-(--xray-text)"
    :aria-label="t('xray.look.legend.label')"
    data-xray-look-legend
  >
    <li
      v-for="item in ITEMS"
      :key="item.key"
      class="flex items-center gap-2 whitespace-nowrap"
    >
      <span class="xray-look-icon" :data-kind="item.kind" aria-hidden="true">
        <UIcon :name="lookIcon(item)" class="size-3.5" />
      </span>
      {{ t(`xray.look.legend.${item.key}`) }}
    </li>
    <li class="flex items-center gap-2 whitespace-nowrap">
      <span
        class="xray-look-swatch inline-block h-3.5 w-5 rounded-[4px] border"
        aria-hidden="true"
      />
      {{
        t(
          room
            ? "xray.look.legend.fine_device"
            : filtered
              ? "xray.look.legend.not_this_kind"
              : "xray.look.legend.fine",
        )
      }}
    </li>
  </ul>
</template>
