<script setup lang="ts">
/**
 * One dashboard, with a row of swatches under it: select a swatch and the
 * dashboard is in that theme. A showcase, not a filter, so nothing of it
 * goes in the address.
 *
 * Written as `::theme-swatches` in the Markdown. It needs nothing from the
 * page around it, so it goes on any page. What a theme is, its page and the
 * colours of its swatch come from `shared/data/themes.json`.
 *
 * - `themes`: the shots of the themes to show, like `theme-nord`, in that
 *   order. Left out, every theme, in the order of `themes.json`.
 * - `start`: the shot of the theme shown first. Left out, Spook. One that
 *   is not in `themes` starts at the first of them instead.
 */
const props = withDefaults(
  defineProps<{
    themes?: string[];
    start?: string;
  }>(),
  { themes: undefined, start: "theme-spook" },
);

const { t } = useI18n();
const { localTo, screenshotLanguage } = useSiteLanguage();
const colorMode = useColorMode();

// A shot `themes.json` does not know is left out, not a broken swatch.
const shown = computed(() =>
  props.themes
    ? props.themes.flatMap((shot) => themeOfShot(shot) ?? [])
    : THEMES,
);

const picked = ref(
  shown.value.some((theme) => theme.shot === props.start)
    ? props.start
    : shown.value[0]?.shot,
);
const current = computed(
  () =>
    shown.value.find((theme) => theme.shot === picked.value) ?? shown.value[0],
);

function picture(theme: ThemeFacets, mode: "light" | "dark"): string {
  const name = `${theme.shot}-dashboard`;
  return `/images/screenshots/${screenshotLanguage(name)}/${mode}/${name}.webp`;
}

// The colours of a swatch, for both modes of the site: CSS picks the one of
// the mode the site is in, so the swatches are right before any script runs.
function swatchColours(theme: ThemeFacets): Record<string, string> {
  const light = themeSwatch(theme, "light");
  const dark = themeSwatch(theme, "dark");
  return {
    "--light-primary": light.primary,
    "--light-background": light.background,
    "--dark-primary": dark.primary,
    "--dark-background": dark.background,
  };
}

// The picture of a swatch somebody is about to select, fetched while they
// point at it or move to it. Once per picture.
const preloaded = new Set<string>();

function preload(theme: ThemeFacets): void {
  const source = picture(theme, colorMode.value === "dark" ? "dark" : "light");
  if (preloaded.has(source)) {
    return;
  }

  preloaded.add(source);
  new Image().src = source;
}

// A radio group: Tab lands on the theme that is picked, the arrows move
// along the row, Enter or Space picks. Picking on Enter and Space only,
// not on every arrow: each pick downloads a whole screenshot.
const group = useTemplateRef<HTMLElement>("group");

// The one swatch Tab stops at. It follows the arrows, so Tab leaves the
// row from where somebody is, instead of jumping back to the picked one.
// Once focus is out of the row, it is the picked one again.
const tabStop = ref(picked.value);

// A page that changes the list can take the picked theme out of it, or
// fill a list that was empty. Then the start, or the first, is picked
// again: otherwise no swatch is picked and Tab has nowhere to stop.
watch(shown, (themes) => {
  const has = (shot: string | undefined) =>
    themes.some((theme) => theme.shot === shot);

  if (!has(picked.value)) {
    picked.value = has(props.start) ? props.start : themes[0]?.shot;
  }

  if (!has(tabStop.value)) {
    tabStop.value = picked.value;
  }
});

function leave(event: FocusEvent): void {
  if (!group.value?.contains(event.relatedTarget as Node | null)) {
    tabStop.value = picked.value;
  }
}

function pick(theme: ThemeFacets): void {
  picked.value = theme.shot;
  tabStop.value = theme.shot;
}

function focused(theme: ThemeFacets): void {
  tabStop.value = theme.shot;
  preload(theme);
}

function move(event: KeyboardEvent, index: number): void {
  const last = shown.value.length - 1;
  const targets: Record<string, number> = {
    ArrowRight: index === last ? 0 : index + 1,
    ArrowDown: index === last ? 0 : index + 1,
    ArrowLeft: index === 0 ? last : index - 1,
    ArrowUp: index === 0 ? last : index - 1,
    Home: 0,
    End: last,
  };
  const next = targets[event.key];
  if (next === undefined) {
    return;
  }

  event.preventDefault();
  group.value
    ?.querySelectorAll<HTMLButtonElement>("[role=radio]")
    [next]?.focus();
}
</script>

<template>
  <figure v-if="current" class="not-prose my-8">
    <!-- One shape for every theme, so a pick never moves the page. Both
         pictures are in the page, CSS shows one. A hidden lazy image is
         never downloaded, so a visitor only loads the one they see. -->
    <div
      class="rounded-2xl bg-(image:--screenshot-backdrop) p-4 ring ring-default sm:p-6"
    >
      <div class="aspect-[16/10] overflow-hidden rounded-lg drop-shadow-xl">
        <img
          :src="picture(current, 'light')"
          :alt="t('themeSwatches.picture', { theme: current.theme })"
          width="2560"
          height="1600"
          loading="lazy"
          class="size-full object-cover dark:hidden"
        />
        <img
          :src="picture(current, 'dark')"
          :alt="t('themeSwatches.picture', { theme: current.theme })"
          width="2560"
          height="1600"
          loading="lazy"
          class="hidden size-full object-cover dark:block"
        />
      </div>
    </div>

    <!-- One line each, cut short when a name is long: a caption that wraps
         for one theme and not for the next moves the swatches under it. -->
    <figcaption
      class="mt-4 flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
    >
      <span class="min-w-0 truncate text-lg font-semibold text-highlighted">
        {{ current.theme }}
      </span>
      <ULink
        :to="localTo(current.page)"
        class="min-w-0 truncate text-sm font-medium text-primary hover:underline sm:shrink-0"
      >
        {{ t("themeSwatches.more", { theme: current.theme }) }}
      </ULink>
    </figcaption>

    <!-- Wrapping, not scrolling: on a phone the row becomes a few rows,
         never wider than the page. -->
    <div
      ref="group"
      role="radiogroup"
      :aria-label="t('themeSwatches.label')"
      class="mt-4 flex flex-wrap gap-1.5"
      @focusout="leave"
    >
      <button
        v-for="(theme, index) in shown"
        :key="theme.shot"
        type="button"
        role="radio"
        :aria-checked="theme.shot === current.shot"
        :aria-label="theme.theme"
        :title="theme.theme"
        :tabindex="theme.shot === tabStop ? 0 : -1"
        :style="swatchColours(theme)"
        class="swatch rounded-full p-1 ring-2 ring-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-safe:transition aria-checked:ring-primary"
        @click="pick(theme)"
        @keydown="move($event, index)"
        @pointerenter="preload(theme)"
        @focus="focused(theme)"
      >
        <!-- Split on the diagonal: the primary of the theme over the
             background of its page. -->
        <span
          aria-hidden="true"
          class="swatch-colours block size-7 rounded-full bg-[linear-gradient(135deg,var(--light-primary)_50%,var(--light-background)_50%)] ring ring-default motion-safe:transition-transform dark:bg-[linear-gradient(135deg,var(--dark-primary)_50%,var(--dark-background)_50%)]"
        />
      </button>
    </div>
  </figure>
</template>

<style scoped>
.swatch:hover .swatch-colours {
  transform: scale(1.1);
}
</style>
