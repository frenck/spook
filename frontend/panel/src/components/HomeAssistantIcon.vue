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
import { onBeforeUnmount, shallowRef, watch } from "vue";
import {
  askIcon,
  canDraw,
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

/**
 * A load that failed, not a set that said it has no such icon, is tried
 * once more a little later: Home Assistant may have been restarting. A
 * page that stays open, like a device's, would keep the placeholder
 * otherwise. A failure is not remembered, so the next visit asks again.
 */
const TRY_AGAIN_AFTER = 5_000;
const again = shallowRef(0);
let triedAgain: string | undefined;
let waiting: ReturnType<typeof setTimeout> | undefined;
// Each ask counts up: only the answer to the last one is drawn.
let asked = 0;
onBeforeUnmount(() => clearTimeout(waiting));

watch(
  () => [props.icon, props.drawn, again.value] as const,
  async ([icon, drawn], previous) => {
    const ask = ++asked;
    clearTimeout(waiting);
    // Another icon asked for gets its own try again, and so does this one
    // asked for anew: a try that was waiting is gone with the change.
    if (icon !== previous?.[0]) {
      triedAgain = undefined;
    }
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
    // Trying again keeps the placeholder up meanwhile.
    loading.value = before === undefined && triedAgain !== icon;
    const answer = await askIcon(icon);
    // Asked for again meanwhile, like while typing, or cleared and picked
    // again: that ask draws it, and has its own try again.
    if (ask !== asked) {
      return;
    }
    // One that did not answer this time keeps what it answered before.
    const earlier = drawnBefore(icon)?.drawing;
    drawing.value = answer ? answer.drawing : earlier;
    loading.value = false;

    // A set that said before it has no such icon may have it now: this
    // failure gets its try again too.
    const failed = answer === undefined && earlier === undefined;
    if (failed && triedAgain !== icon) {
      triedAgain = icon;
      waiting = setTimeout(() => (again.value += 1), TRY_AGAIN_AFTER);
    }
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
