<script setup lang="ts">
/**
 * The icons Material Design Icons misses, to search, filter and pick from.
 *
 * The list comes from one file, `public/data/icons.json`, written by
 * `design/icons/icons.py`: every drawing with its path, so not a single
 * icon is a request of its own. It loads in the browser, once the page is
 * there, and is never in the page itself.
 *
 * The keywords are English, and those of the language the page is read in
 * when there are any: `design/icons/keywords/`, which Weblate translates
 * for the icon picker of Home Assistant. Only that one language loads.
 *
 * The grid draws only the rows on screen, and a few around them. The set
 * grows with every batch, and the browser has to stay as quick with two
 * thousand icons as it is with a hundred: the website of Material Design
 * Icons drew all of them at once, and a phone choked on it.
 */
interface Icon {
  name: string;
  group: string;
  keywords: string[];
  next_to: string[];
  path: string;
}

interface Catalog {
  groups: string[];
  icons: Icon[];
  neighbours: Record<string, string>;
}

// What a search goes through for one icon, worked out once per list.
interface Searchable {
  icon: Icon;
  parts: string[];
  keywords: string[];
  text: string;
}

const ALL = "all";

// The size of a cell. The columns stretch to fill the width; the rows keep
// this height, so where a row is follows from its number.
const CELL_WIDTH = 104;
const ROW_HEIGHT = 96;
// Rows drawn above and below what is on screen, so a quick scroll does not
// show empty space before the next frame.
const OVERSCAN = 3;

const { t } = useI18n();
const config = useRuntimeConfig();
const route = useRoute();
const { language } = useSiteLanguage();

// The keywords in other languages, one chunk each. English is in the list.
const translations = import.meta.glob<Record<string, string>>(
  ["../../../../design/icons/keywords/*.json", "!**/en.json"],
  { import: "default" },
);
const translated = ref<Record<string, string>>({});

const catalog = ref<Catalog>();
const failed = ref(false);

const search = ref("");
const group = ref(ALL);
const selected = ref<string>();
const active = ref(0);
const copied = ref(false);

const scroller = ref<HTMLElement>();
const detail = ref<HTMLElement>();
const width = ref(0);
const height = ref(0);
const scrollTop = ref(0);

/** Lower case, without accents: `löyly` is found by `loyly` too. */
function normalize(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

/** The keywords of an icon in the language of the page, before English. */
function keywordsOf(icon: Icon): string[] {
  const words = Object.prototype.hasOwnProperty.call(
    translated.value,
    icon.name,
  )
    ? translated.value[icon.name]
    : undefined;
  // The comma of the language too: `，` and `、` in Chinese and Japanese.
  const own =
    typeof words === "string"
      ? words
          .split(/[,，、،;；]/)
          .map((keyword) => keyword.trim())
          .filter(Boolean)
      : [];
  return [...new Set([...own, ...icon.keywords])];
}

const mdi = shallowRef<Icon[]>([]);
watch(
  () => Boolean(search.value.trim()),
  async (searching) => {
    if (searching && !mdi.value.length) {
      try {
        const { default: collection } =
          await import("@iconify-json/mdi/icons.json");
        mdi.value = Object.entries(collection.icons)
          .filter(([, drawing]) => !("hidden" in drawing && drawing.hidden))
          .map(([name, drawing]) => ({
            name: `mdi:${name}`,
            group: "mdi",
            keywords: [],
            next_to: [],
            path: drawing.body.match(/ d="([^"]+)"/)?.[1] ?? "",
          }));
      } catch {
        failed.value = true;
      }
    }
  },
);

function fullName(name: string): string {
  return name.startsWith("mdi:") ? name : `spook:${name}`;
}

const searchable = computed<Searchable[]>(() =>
  [...(catalog.value?.icons ?? []), ...mdi.value].map((icon) => {
    const keywords = keywordsOf(icon).map(normalize);
    return {
      icon,
      parts: icon.name.replace(/^mdi:/, "").split("-"),
      keywords,
      text: [
        fullName(icon.name),
        icon.name,
        icon.name.replaceAll("-", " "),
        ...keywords,
      ].join(" | "),
    };
  }),
);

function inGroup(icon: Icon): boolean {
  return group.value === ALL || icon.group === group.value;
}

/**
 * The icons that match the search, best first.
 *
 * Every word typed has to be in the name or the keywords. Then the ones
 * that match most exactly go first: the name itself, a whole keyword, a
 * part of the name. The rest keep the order of the list: by group, then by
 * name, so an icon and its off twin stay together.
 */
const shown = computed<Icon[]>(() => {
  const query = normalize(search.value).trim().replace(/\s+/g, " ");
  if (!query) {
    return (catalog.value?.icons ?? []).filter(inGroup);
  }

  const words = query.split(/[\s-]+/).filter(Boolean);
  const hyphenated = words.join("-");

  const ranked: { icon: Icon; rank: number }[] = [];
  for (const item of searchable.value) {
    if (
      !inGroup(item.icon) ||
      !words.every((word) => item.text.includes(word))
    ) {
      continue;
    }

    let rank = 3;
    if (
      item.icon.name.replace(/^mdi:/, "") === hyphenated ||
      fullName(item.icon.name) === hyphenated
    ) {
      rank = 0;
    } else if (
      item.keywords.includes(query) ||
      words.every((word) => item.parts.includes(word))
    ) {
      rank = 1;
    } else if (
      item.icon.name.includes(hyphenated) ||
      item.keywords.some((keyword) => keyword.startsWith(query))
    ) {
      rank = 2;
    }
    ranked.push({ icon: item.icon, rank });
  }

  // Sorting is stable: within a rank, the order of the list stays.
  return ranked.sort((a, b) => a.rank - b.rank).map(({ icon }) => icon);
});

const total = computed(
  () =>
    (catalog.value?.icons.length ?? 0) +
    (search.value.trim() ? mdi.value.length : 0),
);

function countIn(name: string): number {
  return (catalog.value?.icons ?? []).filter(
    (icon) => name === ALL || icon.group === name,
  ).length;
}

const groupIcons: Record<string, string> = {
  all: "i-mdi-view-grid",
  lights: "i-mdi-lightbulb",
  switches: "i-mdi-light-switch",
  "air-and-heat": "i-mdi-thermostat",
  covers: "i-mdi-window-shutter",
  security: "i-mdi-shield-lock",
  rooms: "i-mdi-floor-plan",
  furniture: "i-mdi-sofa",
  water: "i-mdi-water",
  outdoors: "i-mdi-tree",
  pets: "i-mdi-paw",
  vehicles: "i-mdi-car",
  power: "i-mdi-lightning-bolt",
  appliances: "i-mdi-washing-machine",
  cleaning: "i-mdi-broom",
  media: "i-mdi-music",
  computing: "i-mdi-laptop",
  sensors: "i-mdi-motion-sensor",
  measurements: "i-mdi-ruler",
  weather: "i-mdi-weather-partly-cloudy",
  health: "i-mdi-heart-pulse",
  workshop: "i-mdi-hammer",
  scenes: "i-mdi-palette",
  "home-assistant": "i-mdi-home-assistant",
  protocols: "i-mdi-lan",
};

const groups = computed(() =>
  [ALL, ...(catalog.value?.groups ?? [])].map((name) => ({
    name,
    label: name === ALL ? t("icons.all") : t(`icons.groups.${name}`),
    count: countIn(name),
    icon: groupIcons[name] ?? "i-mdi-shape-outline",
  })),
);

// The virtual grid: how many columns fit, and which rows are on screen.
const columns = computed(() =>
  Math.max(1, Math.floor(width.value / CELL_WIDTH)),
);
const rows = computed(() => Math.ceil(shown.value.length / columns.value));
const firstRow = computed(() =>
  Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - OVERSCAN),
);
const lastRow = computed(() =>
  Math.min(
    rows.value,
    Math.ceil((scrollTop.value + height.value) / ROW_HEIGHT) + OVERSCAN,
  ),
);
const visible = computed(() => {
  const start = firstRow.value * columns.value;
  return shown.value
    .slice(start, lastRow.value * columns.value)
    .map((icon, offset) => ({ icon, index: start + offset }));
});

const current = computed(
  () => searchable.value.find(({ icon }) => icon.name === selected.value)?.icon,
);

// The row it stands in on the contact sheet: its Material Design Icons
// neighbours, with the icon in the middle.
const row = computed(() => {
  const icon = current.value;
  if (!icon || !catalog.value) {
    return [];
  }

  const neighbours = icon.next_to.map((name) => ({
    name: `mdi:${name}`,
    path: catalog.value!.neighbours[name] ?? "",
    own: false,
  }));
  const middle = Math.floor(neighbours.length / 2);
  return [
    ...neighbours.slice(0, middle),
    { name: `spook:${icon.name}`, path: icon.path, own: true },
    ...neighbours.slice(middle),
  ];
});

function optionId(name: string): string {
  return `icon-option-${name}`;
}

const activeId = computed(() => {
  const icon = shown.value[active.value];
  return icon ? optionId(icon.name) : undefined;
});

/** Scroll the grid just enough to show the row of an icon. */
function reveal(index: number): void {
  const element = scroller.value;
  if (!element) {
    return;
  }

  const top = Math.floor(index / columns.value) * ROW_HEIGHT;
  if (top < element.scrollTop) {
    element.scrollTop = top;
  } else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
    element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
  }
  // Now, not on the next scroll event: the active icon has to be drawn for
  // a screen reader to find it.
  scrollTop.value = element.scrollTop;
}

// An icon from the address that the grid does not have yet. Searched for
// in your language, it shows once those words are in: then the grid
// scrolls to it.
let revealWhenShown: string | undefined;

function choose(index: number): void {
  const icon = shown.value[index];
  if (!icon) {
    return;
  }

  // Picked by hand: the icon from the address is no longer waited for.
  revealWhenShown = undefined;
  active.value = index;
  selected.value = icon.name;
  copied.value = false;
  reveal(index);
}

function pick(index: number): void {
  choose(index);
  scroller.value?.focus({ preventScroll: true });

  // What was picked shows under the grid. Bring it up when it is out of
  // sight, which on a phone it mostly is.
  nextTick(() => detail.value?.scrollIntoView({ block: "nearest" }));
}

/**
 * Keep the arrow keys where the eyes are. Scrolled with a wheel or a
 * finger, the active icon can be rows away and not drawn, and a screen
 * reader cannot find an option that is not there: start from the first one
 * on screen instead.
 */
function keepActiveInView(): void {
  // The same height `reveal` measures with: the observed one has fractions,
  // and a row it just revealed could fall outside by one of them.
  const visibleHeight = scroller.value?.clientHeight ?? height.value;
  const first = Math.ceil(scrollTop.value / ROW_HEIGHT) * columns.value;
  const last =
    Math.floor((scrollTop.value + visibleHeight) / ROW_HEIGHT) * columns.value;
  if (active.value < first || active.value >= last) {
    active.value = Math.min(first, Math.max(0, shown.value.length - 1));
  }
}

// The keys of a listbox laid out as a grid: left and right go one icon, up
// and down a row, Page Up and Page Down a screen.
function onKeydown(event: KeyboardEvent): void {
  const last = shown.value.length - 1;
  if (last < 0) {
    return;
  }
  keepActiveInView();

  // The arrows already select. Enter and Space do what a tap does: show
  // what was picked, under the grid.
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    pick(active.value);
    return;
  }

  const perScreen =
    columns.value *
    Math.max(1, Math.floor((scroller.value?.clientHeight ?? 0) / ROW_HEIGHT));
  const moves: Record<string, number> = {
    ArrowRight: active.value + 1,
    ArrowLeft: active.value - 1,
    ArrowDown: active.value + columns.value,
    ArrowUp: active.value - columns.value,
    PageDown: active.value + perScreen,
    PageUp: active.value - perScreen,
    Home: 0,
    End: last,
  };
  const target = moves[event.key];
  if (target === undefined) {
    return;
  }

  event.preventDefault();
  choose(Math.min(last, Math.max(0, target)));
}

let filterChanged = false;

// The same search, with the words of your language in: the results can
// move around the active icon. It stays active, wherever it went.
watch(
  shown,
  (now, before) => {
    if (filterChanged) {
      filterChanged = false;
      return;
    }

    const name = revealWhenShown ?? before?.[active.value]?.name;
    const index = now.findIndex((icon) => icon.name === name);
    // Gone with the words of another language: the nearest one that is
    // still there.
    if (index < 0) {
      active.value = Math.max(0, Math.min(active.value, now.length - 1));
      keepActiveInView();
      return;
    }

    revealWhenShown = undefined;
    active.value = index;
    // The selected icon, the grid follows. Any other moved out of sight:
    // the grid stays put, and the active option comes back into view, as
    // after a scroll.
    if (selected.value === name) {
      reveal(index);
    } else {
      keepActiveInView();
    }
  },
  { flush: "post" },
);

// A new search or group starts at the top, with the best match active.
watch([search, group], () => {
  filterChanged = true;
  revealWhenShown = undefined;
  active.value = 0;
  scrollTop.value = 0;
  if (scroller.value) {
    scroller.value.scrollTop = 0;
  }
});

let frame = 0;
function onScroll(): void {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    scrollTop.value = scroller.value?.scrollTop ?? 0;
    // Scrolled away from the active icon, it is no longer drawn: move it
    // along, or the listbox points a screen reader at nothing.
    keepActiveInView();
  });
}

async function copy(): Promise<void> {
  const name = current.value?.name;
  if (!name) {
    return;
  }

  try {
    await navigator.clipboard.writeText(fullName(name));
    // Another icon picked while the clipboard was busy did not get copied.
    copied.value = selected.value === name;
  } catch {
    // A browser that does not allow it: the name is right there to select.
  }
}

// The columns change with the width, and the scrollbar that appears once the
// list is there takes some of it: the row of the selected icon moves.
// After the grid is drawn again: with fewer columns it grows, and before
// that the browser cuts the scroll short.
watch(
  columns,
  () => {
    if (selected.value) {
      reveal(active.value);
    } else {
      keepActiveInView();
    }
  },
  { flush: "post" },
);

// What is on screen goes in the address, so a link shows the same: a search,
// a group, an icon. Replaced, not added: the back button leaves the page.
// Past the router, which then still has the address it loaded: a link to a
// heading on this page drops these again. A `router.replace` would keep
// them, and scroll the page on every key typed.
watch([search, group, selected], () => {
  // Not before the icons are in: until then, the address is still what
  // the page has to restore, and with no icons it stays what it was.
  if (!catalog.value) {
    return;
  }

  const url = new URL(window.location.href);
  const set = (key: string, value: string | undefined) =>
    value ? url.searchParams.set(key, value) : url.searchParams.delete(key);

  set("q", search.value.trim() || undefined);
  set("group", group.value === ALL ? undefined : group.value);
  set("icon", selected.value);
  window.history.replaceState(window.history.state, "", url);
});

let observer: ResizeObserver | undefined;

// The language of the page. On a page that is not translated yet, which is
// English, the one the reader reads the site in: a Dutch visitor still
// searches in Dutch there. A language without keywords yet is English only.
const keywordLanguage = computed(() =>
  language.value === DEFAULT_LANGUAGE && import.meta.client
    ? preferredLanguage()
    : language.value,
);

watch(
  keywordLanguage,
  async (code, _, onCleanup) => {
    // The language itself, or the one it is a variant of, but not across a
    // script: `zh-Hant` is not `zh-Hans`. Like the bundle does.
    const file = (name: string) =>
      translations[`../../../../design/icons/keywords/${name}.json`];
    const [base, variant] = code.split("-");
    const script = variant !== undefined && /^[A-Z][a-z]{3}$/.test(variant);
    const load = file(code) ?? (script ? undefined : file(base!));

    // A language picked while the one before still loads: only the last
    // one counts.
    let current = true;
    onCleanup(() => {
      current = false;
    });

    let words: Record<string, string> = {};
    try {
      words = load ? await load() : {};
    } catch {
      // Offline, or a chunk of a release before: English still finds them.
    }
    if (current) {
      translated.value = words;
    }
  },
  { immediate: import.meta.client },
);

onMounted(async () => {
  // From the route, not the address bar: while the page hydrates, the
  // router briefly has the address without its query.
  const wanted = (key: string): string | undefined => {
    const value = route.query[key];
    return typeof value === "string" ? value : undefined;
  };
  search.value = wanted("q") ?? "";

  observer = new ResizeObserver(([entry]) => {
    width.value = entry!.contentRect.width;
    height.value = entry!.contentRect.height;
  });
  if (scroller.value) {
    observer.observe(scroller.value);
  }

  // A group button pressed while the icons load wins over the address.
  const groupBeforeLoading = group.value;

  try {
    const response = await fetch(`${config.app.baseURL}data/icons.json`);
    if (!response.ok) {
      throw new Error(`${response.status}`);
    }
    catalog.value = (await response.json()) as Catalog;
  } catch {
    failed.value = true;
    return;
  }

  // The group is kept for the whole visit, so back on this page from
  // another one, the address decides: what it says, or all of them.
  const wantedGroup = wanted("group");
  if (group.value === groupBeforeLoading) {
    group.value =
      wantedGroup && catalog.value.groups.includes(wantedGroup)
        ? wantedGroup
        : ALL;
  }

  // The icon shows, whether the search or group still has it or not. Only
  // when it is in the grid, the grid scrolls to it.
  const wantedIcon = wanted("icon");
  if (
    wantedIcon?.startsWith("mdi:") ||
    catalog.value.icons.some((icon) => icon.name === wantedIcon)
  ) {
    await nextTick();
    selected.value = wantedIcon;
    const index = shown.value.findIndex((icon) => icon.name === wantedIcon);
    if (index >= 0) {
      active.value = index;
      reveal(index);
    } else {
      revealWhenShown = wantedIcon;
    }
  }
});

onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
});
</script>

<template>
  <div
    id="icon-browser"
    class="relative lg:pl-64 not-prose my-8 scroll-mt-24 text-left text-base text-default not-italic"
  >
    <div class="flex flex-col gap-3">
      <UInput
        v-model="search"
        type="search"
        icon="i-mdi-magnify"
        size="lg"
        :placeholder="t('icons.placeholder')"
        :aria-label="t('icons.searchLabel')"
        aria-controls="icon-browser-grid"
        class="w-full"
      />

      <USelect
        v-model="group"
        :items="groups"
        value-key="name"
        :icon="groupIcons[group] ?? 'i-mdi-shape-outline'"
        :aria-label="t('icons.groupsLabel')"
        class="lg:hidden"
      >
        <template #item-label="{ item }"
          >{{ item.label }} ({{ item.count }})</template
        >
      </USelect>

      <div
        role="group"
        :aria-label="t('icons.groupsLabel')"
        class="hidden gap-1.5 lg:flex lg:absolute lg:inset-y-0 lg:left-0 lg:w-60 lg:flex-col lg:overflow-y-auto lg:pr-3"
      >
        <UButton
          v-for="item in groups"
          class="shrink-0 whitespace-nowrap"
          :icon="item.icon"
          :key="item.name"
          size="xs"
          :color="group === item.name ? 'primary' : 'neutral'"
          :variant="group === item.name ? 'solid' : 'outline'"
          :aria-pressed="group === item.name"
          @click="group = item.name"
        >
          {{ item.label }}
          <span class="ml-auto font-mono opacity-70">{{ item.count }}</span>
        </UButton>
      </div>

      <p
        class="font-mono text-xs tracking-[0.1em] text-muted uppercase"
        aria-live="polite"
      >
        <template v-if="failed">{{ t("icons.failed") }}</template>
        <template v-else-if="!catalog">{{ t("icons.loading") }}</template>
        <template v-else-if="shown.length === total">
          {{ t("icons.count", { count: total }, total) }}
        </template>
        <template v-else>
          {{ t("icons.shown", { shown: shown.length, total }) }}
        </template>
      </p>
    </div>

    <div
      id="icon-browser-grid"
      ref="scroller"
      role="listbox"
      tabindex="0"
      :aria-label="t('icons.label')"
      :aria-activedescendant="activeId"
      class="group/grid relative mt-3 overflow-y-auto overscroll-contain rounded-xl border border-default focus-visible:outline-2 focus-visible:outline-primary"
      :style="{
        // As high as its rows, up to most of a screen: a short list does
        // not leave a box of empty space.
        height: `min(65vh, 56rem, ${Math.max(rows, 1) * ROW_HEIGHT + 2}px)`,
      }"
      @focus="keepActiveInView"
      @keydown="onKeydown"
      @scroll.passive="onScroll"
    >
      <div :style="{ height: `${rows * ROW_HEIGHT}px` }" class="relative">
        <div
          class="absolute inset-x-0 grid"
          :style="{
            top: `${firstRow * ROW_HEIGHT}px`,
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridAutoRows: `${ROW_HEIGHT}px`,
          }"
        >
          <div
            v-for="{ icon, index } in visible"
            :id="optionId(icon.name)"
            :key="icon.name"
            role="option"
            :aria-selected="icon.name === selected"
            :aria-setsize="shown.length"
            :aria-posinset="index + 1"
            :class="[
              'm-1 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg px-1 text-center transition-colors',
              icon.name === selected
                ? 'bg-primary/10 text-primary ring-1 ring-primary'
                : 'text-highlighted hover:bg-elevated',
              // Where the arrow keys are, while the grid has the focus.
              index === active &&
                'group-focus-visible/grid:outline-2 group-focus-visible/grid:-outline-offset-2 group-focus-visible/grid:outline-primary/60',
            ]"
            @click="pick(index)"
          >
            <svg
              viewBox="0 0 24 24"
              class="size-8 shrink-0 fill-current"
              aria-hidden="true"
            >
              <path :d="icon.path" />
            </svg>
            <span
              class="line-clamp-2 text-[11px]/tight [overflow-wrap:anywhere] text-muted"
            >
              {{ search.trim() ? fullName(icon.name) : icon.name }}
            </span>
          </div>
        </div>
      </div>

      <p
        v-if="catalog && !shown.length"
        class="absolute inset-0 grid place-items-center p-6 text-center text-muted"
      >
        {{ t("icons.none") }}
      </p>
    </div>

    <div
      ref="detail"
      class="mt-3 min-h-40 rounded-xl border border-default p-4 sm:p-5"
    >
      <p v-if="!current" class="py-10 text-center text-sm text-muted">
        {{ t("icons.hint") }}
      </p>

      <div v-else class="flex flex-col gap-5 sm:flex-row sm:items-start">
        <svg
          viewBox="0 0 24 24"
          class="size-24 shrink-0 self-center fill-current text-highlighted sm:self-start"
          role="img"
          :aria-label="fullName(current.name)"
        >
          <path :d="current.path" />
        </svg>

        <div class="flex min-w-0 flex-1 flex-col gap-4">
          <div class="flex flex-wrap items-center gap-2">
            <code
              class="rounded-md bg-elevated px-2 py-1 font-mono text-sm [overflow-wrap:anywhere] text-highlighted select-all"
            >
              {{ fullName(current.name) }}
            </code>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="copied ? 'i-mdi-check' : 'i-mdi-content-copy'"
              :aria-label="
                t('icons.copyName', { name: fullName(current.name) })
              "
              @click="copy"
            >
              {{ copied ? t("icons.copied") : t("icons.copy") }}
            </UButton>
            <span class="sr-only" aria-live="polite">
              {{ copied ? t("icons.copied") : "" }}
            </span>
            <UBadge color="neutral" variant="soft" size="sm">
              {{
                current.group === "mdi"
                  ? "Material Design Icons"
                  : t(`icons.groups.${current.group}`)
              }}
            </UBadge>
          </div>

          <div v-if="current.group !== 'mdi'">
            <p class="mb-1.5 text-xs font-semibold text-muted">
              {{ t("icons.keywords") }}
            </p>
            <ul class="flex flex-wrap gap-1.5">
              <li v-for="keyword in keywordsOf(current)" :key="keyword">
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ keyword }}
                </UBadge>
              </li>
            </ul>
          </div>

          <div v-if="current.group !== 'mdi'">
            <p class="mb-1.5 text-xs font-semibold text-muted">
              {{ t("icons.nextTo") }}
            </p>
            <ul class="flex flex-wrap gap-x-4 gap-y-2">
              <li
                v-for="neighbour in row"
                :key="neighbour.name"
                class="flex w-20 flex-col items-center gap-1 text-center"
              >
                <svg
                  viewBox="0 0 24 24"
                  :class="[
                    'size-8 fill-current',
                    neighbour.own ? 'text-primary' : 'text-highlighted',
                  ]"
                  aria-hidden="true"
                >
                  <path :d="neighbour.path" />
                </svg>
                <span
                  class="text-[11px]/tight [overflow-wrap:anywhere] text-muted"
                >
                  {{ neighbour.name }}
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
