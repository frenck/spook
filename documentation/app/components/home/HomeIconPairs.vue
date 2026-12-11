<script setup lang="ts">
/**
 * A dozen icons people know from Material Design Icons, each next to its
 * twin in Spook's `spook:` set: off, halfway, or open.
 *
 * Only these twelve drawings are read, straight from `design/icons/`, and
 * they go into the page itself. The whole set is four megabytes, and is
 * for the icon browser alone.
 */
const drawings = import.meta.glob<string>(
  [
    "../../../../design/icons/air-and-heat/heat-pump-off.svg",
    "../../../../design/icons/covers/window-shutter-50.svg",
    "../../../../design/icons/lights/ceiling-light-off.svg",
    "../../../../design/icons/covers/garage-50.svg",
    "../../../../design/icons/covers/awning-50.svg",
    "../../../../design/icons/lights/floor-lamp-off.svg",
    "../../../../design/icons/lights/led-strip-off.svg",
    "../../../../design/icons/appliances/washing-machine-open.svg",
    "../../../../design/icons/power/solar-panel-off.svg",
    "../../../../design/icons/outdoors/robot-mower-off.svg",
    "../../../../design/icons/security/doorbell-off.svg",
    "../../../../design/icons/appliances/dishwasher-open.svg",
  ],
  { query: "?raw", import: "default", eager: true },
);

// The Material Design Icon first, then the one of Spook it sits next to.
const PAIRS = [
  ["heat-pump", "heat-pump-off"],
  ["window-shutter", "window-shutter-50"],
  ["ceiling-light", "ceiling-light-off"],
  ["garage", "garage-50"],
  ["awning", "awning-50"],
  ["floor-lamp", "floor-lamp-off"],
  ["led-strip", "led-strip-off"],
  ["washing-machine", "washing-machine-open"],
  ["solar-panel", "solar-panel-off"],
  ["robot-mower", "robot-mower-off"],
  ["doorbell", "doorbell-off"],
  ["dishwasher", "dishwasher-open"],
] as const;

// Every drawing of the set is one path, the lint of the set holds it to
// that, so its `d` is all the browser needs.
const pathOf = (name: string): string => {
  const file = Object.keys(drawings).find((key) =>
    key.endsWith(`/${name}.svg`),
  );
  return (file && drawings[file]?.match(/ d="([^"]+)"/)?.[1]) ?? "";
};

const pairs = PAIRS.map(([known, spook]) => ({
  known: `i-mdi-${known}`,
  spook,
  path: pathOf(spook),
  // The full name, cut after each hyphen, the hyphen kept
  parts: `spook:${spook}`.split(/(?<=-)/),
}));
</script>

<template>
  <ul
    class="reveal-stagger grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
  >
    <!-- Six on a phone, where twelve would be a long scroll -->
    <li
      v-for="(pair, index) in pairs"
      :key="pair.spook"
      :class="index >= 6 ? 'hidden sm:flex' : 'flex'"
      class="flex-col items-center gap-2 rounded-xl border border-default bg-default px-2 py-4"
    >
      <div class="flex items-center gap-3">
        <UIcon :name="pair.known" class="size-8 text-dimmed" />
        <svg
          viewBox="0 0 24 24"
          class="size-8 fill-current text-primary"
          aria-hidden="true"
        >
          <path :d="pair.path" />
        </svg>
      </div>
      <!-- A long name wraps after a hyphen, never inside a word -->
      <code class="max-w-full text-center font-mono text-[11px] text-muted">
        <template v-for="(part, index) in pair.parts" :key="index">
          <wbr v-if="index" />{{ part }}
        </template>
      </code>
    </li>
  </ul>
</template>
