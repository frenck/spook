<script setup lang="ts" generic="Line extends LineLook">
/**
 * Under the picture of Connections, the same on the whole home, a floor
 * and a room: what the picture means, and the card of the line pointed at,
 * with the focus or picked, in its place. The two share one place, as tall
 * as the taller of them: picking a line never moves the frame.
 *
 * On a phone the legend waits behind a button: in the frame it would take
 * the whole house's room. The card floats right under the bars over the
 * picture, and the picture moves until the line's ends are clear of it:
 * the next tap goes through it, to the lines under it, all but Let go.
 *
 * A picked line is said in a live region that is always there: a region
 * that comes with its words is not heard everywhere.
 *
 * The page's own signs go in the slot, after the ones every page has.
 */
import { useId } from "vue";
import type { ConnectionLines } from "../../composables/xray-connection-lines";
import { useStrings } from "../../composables/strings";
import type { LineLook } from "../../xray-connections-drawing";
import XrayLineSample from "./XrayLineSample.vue";

defineProps<{
  lines: ConnectionLines<Line>;
  /**
   * A network drawn here, in whose colour the samples are: a line is in
   * its network's colour, and Other in grey beside it.
   */
  way: string;
  /** Whether a line runs over a network I only know the hub of. */
  hasOther: boolean;
}>();
const t = useStrings();
const legendId = useId();

/**
 * The legend's lines, every kind the picture draws: how strong, the
 * likely way, through a hub, and what a network says of one.
 */
const LEGEND_LINES = [
  { key: "strong", look: { strength: "strong" } },
  { key: "medium", look: { strength: "medium" } },
  { key: "weak", look: { strength: "weak" } },
  { key: "none", look: { strength: "none" } },
  { key: "probably", look: { strength: "strong", probably: true } },
  { key: "hub", look: { tube: true } },
  { key: "hub_weak", look: { tube: true, strength: "weak" } },
  { key: "unreachable", look: { tube: true, status: "unreachable" } },
  { key: "issue", look: { tube: true, status: "issue" } },
  { key: "one_way", look: { tube: true, status: "one_way" } },
] as const;
// Weak is a line here: the legend's own word for a weak icon stays.
const legendLabel = (key: string) =>
  t(`xray.connections.legend.${key === "weak" ? "weak_line" : key}`);
</script>

<template>
  <!-- A button a finger finds: 44 pixels, its name said. -->
  <UButton
    class="xray-float size-11 shrink-0 justify-center sm:hidden"
    icon="i-mdi-map-legend"
    color="neutral"
    variant="ghost"
    :aria-label="t('xray.connections.legend.label')"
    :aria-expanded="lines.legendOpen.value"
    :aria-controls="legendId"
    data-xray-legend-open
    @click="lines.toggleLegend"
  />
  <div
    :ref="lines.holdPlace"
    class="grid min-w-0 flex-1 max-sm:pointer-events-none max-sm:absolute max-sm:inset-x-4 max-sm:bottom-full max-sm:mb-1"
    :style="
      lines.cardTop.value === undefined
        ? undefined
        : { top: `${lines.cardTop.value}px`, bottom: 'auto' }
    "
    data-xray-legend-place
  >
    <ul
      :id="legendId"
      class="xray-float pointer-events-auto col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-2 text-xs font-medium text-(--xray-muted) sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5 sm:py-2.5 sm:text-[12.5px]"
      :class="{
        invisible: lines.carded.value,
        'max-sm:hidden': !lines.legendOpen.value,
      }"
      :aria-label="t('xray.connections.legend.label')"
      :aria-hidden="lines.carded.value ? 'true' : undefined"
      data-xray-legend
      @pointerdown.stop
      @wheel.stop
    >
      <!--
        A matrix: a device's own line on top, how strong, and a line to a
        hub under it, with what its network says. In the colour of a
        network drawn here: Other is grey beside them, as in the picture.
      -->
      <li
        class="grid w-full grid-cols-[repeat(2,max-content)] gap-x-3 gap-y-1 sm:grid-cols-[repeat(5,max-content)]"
        :data-way="way"
        data-xray-legend-lines
      >
        <span
          v-for="sample in LEGEND_LINES"
          :key="sample.key"
          class="flex items-center gap-1 whitespace-nowrap"
          :data-xray-legend-line="sample.key"
        >
          <XrayLineSample v-bind="sample.look" />
          <span class="font-semibold text-(--xray-text)">
            {{ legendLabel(sample.key) }}
          </span>
        </span>
      </li>
      <li
        v-if="hasOther"
        class="flex items-center gap-1"
        data-way="hub"
        data-xray-legend-other
      >
        <XrayLineSample tube />
        <span>{{ t("xray.connections.legend.other") }}</span>
      </li>
      <li class="flex items-center gap-2">
        <span
          class="xray-icon"
          data-sample
          data-passes-on
          style="--xray-way: var(--xray-muted)"
          aria-hidden="true"
        />
        <span>
          <b class="font-semibold text-(--xray-text)">
            {{ t("xray.connections.legend.passes_on") }}
          </b>
          <span class="ms-1 max-sm:hidden" data-xray-legend-text>
            {{ t("xray.connections.legend.passes_on_text") }}
          </span>
        </span>
      </li>
      <li class="flex items-center gap-2">
        <span class="xray-icon" data-sample data-weak aria-hidden="true" />
        <b class="font-semibold text-(--xray-text)">
          {{ t("xray.connections.legend.weak") }}
        </b>
      </li>
      <li class="flex items-center gap-2">
        <span class="xray-icon" data-sample data-sleeps aria-hidden="true" />
        <b class="font-semibold text-(--xray-text)">
          {{ t("xray.connections.legend.sleeps") }}
        </b>
      </li>
      <slot />
    </ul>

    <!--
      The line pointed at, with the focus, or picked: in words. On a phone
      it floats under the bars over the picture: the next tap goes through
      it, to the lines under it, all but Let go.
    -->
    <section
      v-if="lines.carded.value"
      class="xray-float col-start-1 row-start-1 flex min-w-0 items-start gap-3 px-3.5 py-2.5 text-[12.5px] text-(--xray-muted) sm:pointer-events-auto"
      :data-way="lines.carded.value.line.protocol"
      data-xray-line-card
      @pointerdown.stop
      @wheel.stop
    >
      <XrayLineSample
        class="mt-1"
        :strength="lines.carded.value.line.strength"
        :probably="lines.carded.value.line.probably"
        :tube="lines.carded.value.line.throughHub"
        :status="lines.carded.value.line.status"
      />
      <div class="min-w-0 flex-1 wrap-anywhere">
        <p class="text-[13.5px] font-semibold text-(--xray-highlighted)">
          {{ lines.carded.value.title }}
        </p>
        <p class="mt-0.5 leading-snug" data-xray-line-card-facts>
          {{ lines.carded.value.facts.join(" ") }}
          <span v-if="lines.carded.value.here" class="text-(--xray-text)">
            {{ lines.carded.value.here }}
          </span>
        </p>
      </div>
      <!-- Only on the card of the line picked: on another, Let go would let
      go of a line this card does not say. -->
      <UButton
        v-if="lines.pickedNow.value?.key === lines.carded.value.line.key"
        class="pointer-events-auto -me-1.5 shrink-0"
        icon="i-mdi-close"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-label="t('xray.connections.line.let_go')"
        data-xray-let-go
        @click="lines.letGo()"
      />
    </section>
  </div>
  <p class="sr-only" aria-live="polite" data-xray-line-said>
    {{ lines.said.value }}
  </p>
</template>
