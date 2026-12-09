<script setup lang="ts">
/**
 * The frame of a picture: its legend, More and the zoom, under it or in
 * its corner, as the page lays it out with its own classes. One frame for
 * every picture, so what moving it out of the canvas broke stays fixed in
 * one place:
 *
 * - The frame passes the keyboard on to the picture: after Zoom in, the
 *   arrows still move it.
 * - A pointer that comes up over the frame ends a pan, also one that did
 *   not travel far enough for the picture to hold on to it.
 * - A press or a wheel on the zoom stays off the picture.
 *
 * Whatever goes before the zoom, like the legend, is the default slot.
 * What sits right beside the zoom, like More to the right, is `beside`;
 * `controls` lays the two out, `zoom` the buttons themselves.
 *
 * Fit says what it does next: a picture that rests larger than whole, so
 * it reads, shows whole on request, and the next press takes it back. Its
 * name changes rather than a pressed state: after a move it is neither.
 * A focused button is not always read again, so a status says what
 * happened.
 */
import { computed, ref, watch } from "vue";
import { useStrings } from "../../composables/strings";

const props = defineProps<{
  /** The picture it zooms; not there until the picture is drawn. */
  picture?: {
    zoomIn: () => void;
    zoomOut: () => void;
    fit: () => void;
    canZoomIn: boolean;
    canZoomOut: boolean;
    /** Whether the next Fit shows the whole picture, or goes back. */
    fitShowsWhole?: boolean;
    /** Whether the picture shows whole on request at all. */
    canShowWhole?: boolean;
    /** Whether it shows whole now, with the room for it. */
    showingWhole?: boolean;
    /** Whether it shows whole at rest; a picture without says nothing. */
    restsWhole?: boolean;
  } | null;
  /** The picture's own pan and zoom handlers, see `usePanZoom`. */
  handlers?: {
    keydown?: (event: KeyboardEvent) => void;
    pointerup?: (event: PointerEvent) => void;
    pointercancel?: (event: PointerEvent) => void;
  };
  /** How `beside` and the zoom sit together; a row of the frame's own. */
  controls?: string;
  /** How the zoom lays out its buttons, and where it goes. */
  zoom?: string;
}>();
const t = useStrings();

const fitLabel = computed(() => {
  if (!props.picture?.canShowWhole) {
    // Too large to read whole and too large to show whole: Fit only goes
    // back to where the picture opened.
    return props.picture?.restsWhole === false
      ? t("xray.picture.back_to_start")
      : t("xray.picture.fit");
  }
  return props.picture.fitShowsWhole
    ? t("xray.picture.show_whole")
    : t("xray.picture.back_to_readable");
});

/**
 * What the last Fit did, for a screen reader. Said once it happened, from
 * the button or the 0 key, never when the picture first shows.
 */
const status = ref("");
watch(
  () => [props.picture?.showingWhole, props.picture?.fitShowsWhole] as const,
  ([whole, next], [wasWhole, wasNext]) => {
    if (wasWhole === undefined) {
      return;
    }
    // Back, from Fit or because whole no longer fits, like on a phone
    // turned on its side: said either way.
    if (!whole && wasWhole) {
      status.value = t("xray.picture.shown_readable");
      return;
    }
    if (!props.picture?.canShowWhole) {
      return;
    }
    if (whole && !next && (!wasWhole || wasNext)) {
      status.value = t("xray.picture.shown_whole");
    } else if (whole && next && !wasNext) {
      // Moved: the next press says it again, and the same words would be
      // silent.
      status.value = "";
    }
  },
);
</script>

<template>
  <div
    @keydown="handlers?.keydown?.($event)"
    @pointerup="handlers?.pointerup?.($event)"
    @pointercancel="handlers?.pointercancel?.($event)"
  >
    <slot />

    <div
      :class="controls ?? 'contents'"
      data-xray-frame-controls
      @pointerdown.stop
      @wheel.stop
    >
      <slot name="beside" />
      <div class="xray-float flex p-1" :class="zoom" data-xray-frame-zoom>
        <UButton
          icon="i-mdi-plus"
          color="neutral"
          variant="ghost"
          :aria-label="t('xray.picture.zoom_in')"
          :disabled="!picture?.canZoomIn"
          @click="picture?.zoomIn()"
        />
        <UButton
          icon="i-mdi-minus"
          color="neutral"
          variant="ghost"
          :aria-label="t('xray.picture.zoom_out')"
          :disabled="!picture?.canZoomOut"
          @click="picture?.zoomOut()"
        />
        <UButton
          icon="i-mdi-fit-to-screen-outline"
          color="neutral"
          variant="ghost"
          :aria-label="fitLabel"
          data-xray-frame-fit
          @click="picture?.fit()"
        />
      </div>
    </div>
    <span class="sr-only" role="status" data-xray-frame-status>{{
      status
    }}</span>
  </div>
</template>
