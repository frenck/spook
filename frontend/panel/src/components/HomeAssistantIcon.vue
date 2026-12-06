<script setup lang="ts">
/**
 * An icon somebody picked, like `mdi:hammer` or `spook:ghost`, drawn the
 * way Home Assistant draws it. See `src/home-assistant-icons.ts`.
 *
 * Something that is no icon Home Assistant has, or nothing at all, gets a
 * placeholder: never the text. It is only a picture. What it stands for is
 * said in text next to it.
 */
import { shallowRef, watch } from "vue";
import { canDraw, drawIcon, type IconDrawing } from "../home-assistant-icons";

const props = defineProps<{
  /** Like `mdi:hammer`. */
  icon?: string;
  /**
   * How to draw it, for who has that already, like the Icons tab for the
   * `my:` icons: then nothing is asked.
   */
  drawn?: IconDrawing;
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

    loading.value = true;
    const found = await drawIcon(icon);
    // Another icon was asked for meanwhile, like while typing.
    if (props.icon !== icon || props.drawn) {
      return;
    }
    drawing.value = found;
    loading.value = false;
  },
  { immediate: true },
);
</script>

<template>
  <svg
    v-if="drawing"
    :viewBox="drawing.viewBox ?? '0 0 24 24'"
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
  <span v-else-if="loading" class="shrink-0" aria-hidden="true" />
  <UIcon
    v-else
    name="i-mdi-help-circle-outline"
    class="shrink-0 opacity-60"
    aria-hidden="true"
    data-icon-placeholder
  />
</template>
