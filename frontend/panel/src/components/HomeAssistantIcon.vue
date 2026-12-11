<script setup lang="ts">
/**
 * An icon somebody picked, like `mdi:hammer` or `spook:ghost`, drawn the
 * way Home Assistant draws it. See `src/home-assistant-icons.ts`. As big
 * as its text, like the panel's own icons, unless a class says otherwise.
 *
 * Something that is no icon Home Assistant has, or nothing at all, gets a
 * placeholder: never the text. It is only a picture. What it stands for is
 * said in text next to it.
 */
import { shallowRef, watch } from "vue";
import {
  canDraw,
  drawIcon,
  drawnBefore,
  type IconDrawing,
} from "../home-assistant-icons";
import type { Icon } from "../spook-icons";

const props = defineProps<{
  /** Like `mdi:hammer`. */
  icon?: string;
  /**
   * How to draw it, for who has that already, like the Icons tab for the
   * `my:` icons: then nothing is asked.
   */
  drawn?: IconDrawing;
  /**
   * What stands in for an icon that cannot be drawn, like X-ray's icon for
   * an area, or its own one of a device. A question mark, a little faded,
   * without one.
   */
  fallback?: Icon;
}>();

const drawing = shallowRef<IconDrawing>();
// Until the path is there. An empty box meanwhile, not the placeholder,
// which would flash by for every icon that is fine.
const loading = shallowRef(false);

watch(
  () => [props.icon, props.drawn] as const,
  async ([icon, drawn]) => {
    drawing.value = drawn;
    if (drawn) {
      loading.value = false;
      return;
    }
    if (!canDraw(icon)) {
      loading.value = false;
      return;
    }

    // Drawn before this session: drawn right away, and asked again behind
    // it, as a `my:` icon can change meanwhile.
    const before = drawnBefore(icon);
    drawing.value = before?.drawing;
    loading.value = before === undefined;
    const found = await drawIcon(icon);
    // Another icon was asked for meanwhile, like while typing.
    if (props.icon !== icon || props.drawn) {
      return;
    }
    // One that did not answer this time keeps what it answered before.
    drawing.value = found ?? drawnBefore(icon)?.drawing;
    loading.value = false;
  },
  { immediate: true },
);
</script>

<template>
  <svg
    v-if="drawing"
    :viewBox="drawing.viewBox ?? '0 0 24 24'"
    width="1em"
    height="1em"
    class="shrink-0 fill-current"
    aria-hidden="true"
    focusable="false"
    data-icon-drawing
  >
    <path
      v-if="drawing.secondaryPath"
      :d="drawing.secondaryPath"
      opacity="0.5"
    />
    <path :d="drawing.path" />
  </svg>
  <span
    v-else-if="loading"
    class="shrink-0"
    aria-hidden="true"
    data-icon-loading
  />
  <UIcon
    v-else
    :name="fallback ?? 'i-mdi-help-circle-outline'"
    class="shrink-0"
    :class="{ 'opacity-60': !fallback }"
    aria-hidden="true"
    data-icon-placeholder
  />
</template>
