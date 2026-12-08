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
 */
import { useStrings } from "../../composables/strings";

defineProps<{
  /** The picture it zooms; not there until the picture is drawn. */
  picture?: {
    zoomIn: () => void;
    zoomOut: () => void;
    fit: () => void;
    canZoomIn: boolean;
    canZoomOut: boolean;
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
          :aria-label="t('xray.picture.fit')"
          @click="picture?.fit()"
        />
      </div>
    </div>
  </div>
</template>
