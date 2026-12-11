<script setup lang="ts">
/**
 * Buttons to narrow the theme gallery down: by its section, by whether it
 * has a light mode, and by the colour it reads as. One choice per row, and
 * a theme has to fit all three.
 *
 * Written as `::theme-filter` in the Markdown, above the gallery. The cards
 * are their own components, further down the page: they read the filter
 * from `useThemeFilter` and hide themselves. What a theme is comes from
 * `shared/data/themes.json`.
 */
type Axis = keyof ThemeFilter;

const { t } = useI18n();
const route = useRoute();
const filter = useThemeFilter();

// A colour no theme has is a button that can only empty the page.
const COLOURS = THEME_COLOURS.filter((colour) =>
  THEMES.some((theme) => theme.colour === colour),
);

const CHOICES: Record<Axis, readonly string[]> = {
  kind: THEME_KINDS,
  mode: THEME_MODES,
  colour: COLOURS,
};

// The dot in front of a colour, so the word is not all there is to go by.
const SWATCHES: Record<ThemeColour, string> = {
  red: "bg-red-500",
  orange: "bg-orange-500",
  yellow: "bg-yellow-400",
  green: "bg-green-500",
  blue: "bg-blue-500",
  purple: "bg-purple-500",
  pink: "bg-pink-500",
  neutral: "bg-neutral-400",
  rainbow:
    "bg-[conic-gradient(var(--color-red-500),var(--color-yellow-400),var(--color-green-500),var(--color-blue-500),var(--color-purple-500),var(--color-red-500))]",
};

const rows = computed(() =>
  (Object.keys(CHOICES) as Axis[]).map((axis) => ({
    axis,
    label: t(`themeFilter.${axis}`),
    choices: ["all", ...CHOICES[axis]].map((value) => ({
      value,
      label:
        value === "all"
          ? t("themeFilter.all")
          : t(`themeFilter.${axis}s.${value}`),
      swatch:
        axis === "colour" && value !== "all"
          ? SWATCHES[value as ThemeColour]
          : undefined,
    })),
  })),
);

const shown = computed(
  () => THEMES.filter((theme) => themeMatches(theme, filter.value)).length,
);
const filtered = computed(() =>
  Object.values(filter.value).some((value) => value !== "all"),
);

function pick(axis: Axis, value: string): void {
  filter.value = { ...filter.value, [axis]: value };
}

function reset(): void {
  filter.value = { ...NO_THEME_FILTER };
}

// The address, read leniently: a value the gallery does not know, from an
// old link or a typo, is the same as no value at all.
function fromQuery(query: typeof route.query): ThemeFilter {
  const read = (axis: Axis) => {
    const value = query[axis];
    return typeof value === "string" && CHOICES[axis].includes(value)
      ? value
      : "all";
  };

  return {
    kind: read("kind"),
    mode: read("mode"),
    colour: read("colour"),
  } as ThemeFilter;
}

function sameFilter(one: ThemeFilter, other: ThemeFilter): boolean {
  return (Object.keys(CHOICES) as Axis[]).every(
    (axis) => one[axis] === other[axis],
  );
}

// Only in the browser: the server builds the page once, for every address,
// so what it sends shows every theme.
onMounted(() => {
  filter.value = fromQuery(route.query);
});

// A link to the gallery with another filter, followed while on it.
watch(
  () => route.query,
  (query) => {
    const wanted = fromQuery(query);
    if (!sameFilter(wanted, filter.value)) {
      filter.value = wanted;
    }
  },
);

// The filter goes in the address, so a link shows the same themes.
// Replaced, not pushed: the back button leaves the page instead of undoing
// one button at a time. Past the router, like the icon browser: a
// `router.replace` scrolls to the heading in the address on every button.
// Other keys in the address stay what they were.
const stopWriting = watch(filter, (value) => {
  const url = new URL(window.location.href);
  for (const axis of Object.keys(CHOICES) as Axis[]) {
    if (value[axis] === "all") {
      url.searchParams.delete(axis);
    } else {
      url.searchParams.set(axis, value[axis]);
    }
  }

  window.history.replaceState(window.history.state, "", url);
});

// The filter is shared, and the cards are on other pages too: leave them
// all showing for the next page. Without writing it to the address, which
// by now is the one of that next page.
onBeforeUnmount(() => {
  stopWriting();
  reset();
});
</script>

<template>
  <div
    role="group"
    :aria-label="t('themeFilter.label')"
    class="not-prose my-8 space-y-3"
  >
    <div
      v-for="row in rows"
      :key="row.axis"
      role="group"
      :aria-labelledby="`theme-filter-${row.axis}`"
      class="flex flex-col gap-1.5 sm:flex-row sm:items-baseline sm:gap-3"
    >
      <span
        :id="`theme-filter-${row.axis}`"
        class="shrink-0 font-mono text-xs uppercase tracking-[0.1em] text-muted sm:w-20"
      >
        {{ row.label }}
      </span>
      <!-- Buttons that wrap, not tabs: ten colours on a phone go to a
           second line instead of out of the page. -->
      <div class="flex min-w-0 flex-wrap gap-1.5">
        <UButton
          v-for="choice in row.choices"
          :key="choice.value"
          :label="choice.label"
          :aria-pressed="filter[row.axis] === choice.value"
          :color="filter[row.axis] === choice.value ? 'primary' : 'neutral'"
          :variant="filter[row.axis] === choice.value ? 'solid' : 'outline'"
          size="xs"
          @click="pick(row.axis, choice.value)"
        >
          <template v-if="choice.swatch" #leading>
            <span
              aria-hidden="true"
              class="size-2.5 shrink-0 rounded-full ring ring-default"
              :class="choice.swatch"
            />
          </template>
        </UButton>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p
        class="font-mono text-xs uppercase tracking-[0.1em] text-muted"
        aria-live="polite"
      >
        {{ t("themeFilter.shown", { shown, total: THEMES.length }) }}
      </p>
      <UButton
        v-if="filtered && shown"
        :label="t('themeFilter.reset')"
        color="neutral"
        variant="link"
        size="xs"
        icon="i-mdi-close"
        @click="reset"
      />
    </div>

    <div
      v-if="!shown"
      class="flex flex-col items-start gap-3 rounded-xl px-4 py-6 ring ring-default sm:flex-row sm:items-center sm:justify-between"
    >
      <p class="text-muted">{{ t("themeFilter.none") }}</p>
      <UButton
        :label="t('themeFilter.reset')"
        color="primary"
        variant="soft"
        size="sm"
        @click="reset"
      />
    </div>
  </div>
</template>

<style>
/*
 * A card the filter hides has `hidden`. A group of cards with none left
 * goes too, and so does the heading right above it: a heading over nothing
 * reads like a section that broke. Hidden, never removed: its anchor is
 * linked from elsewhere, and it is back the moment a card is.
 */
:has(> [data-theme-card]):not(:has(> [data-theme-card]:not([hidden]))),
h2:has(+ * > [data-theme-card]):not(
    :has(+ * > [data-theme-card]:not([hidden]))
  ) {
  display: none;
}
</style>
