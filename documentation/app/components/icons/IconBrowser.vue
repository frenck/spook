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
 * Twins, the drawings of one thing in its states, modes and positions, come
 * in that file next to each other, with the thing they share: the grid shows
 * them as one. So does the name a person reads, like "Heat pump, off". That
 * one is English, and only shows on the English page: the other languages
 * keep the `spook:` name rather than an English name posing as theirs.
 *
 * Render results in batches so the page can scroll naturally on a phone.
 *
 * A selected icon opens in a panel at the side, or at the bottom on a phone,
 * that leaves the grid as it is: select another one, and the panel shows
 * that one.
 */
import { useMediaQuery } from "@vueuse/core";

interface Icon {
  name: string;
  // English, and absent on the icons of Material Design Icons.
  label?: string;
  group: string;
  // The thing it is a twin of, when it has twins.
  twin?: string;
  keywords: string[];
  next_to: string[];
  path: string;
}

interface Catalog {
  groups: string[];
  popular: string[];
  icons: Icon[];
  neighbours: Record<string, string>;
}

// A twin group in the grid: a line with the thing, before its first twin.
interface Tile {
  icon: Icon;
  // The index of its button among the buttons of the grid.
  index: number;
  // The thing its twins share, on the first of them.
  heading?: string;
  // A thing of one, after a twin group: it starts a row of its own.
  breaks?: boolean;
}

// What a search goes through for one icon, worked out once per list.
interface Searchable {
  icon: Icon;
  parts: string[];
  keywords: string[];
  text: string;
}

const ALL = "all";
const POPULAR = "popular";

// Where to ask for an icon that is not there: the ideas in the discussions,
// the place the issue forms send ideas to. Prefilled in English, the
// language the repository is kept in.
const ASK_FOR_ICON = "https://github.com/frenck/spook/discussions/new";

const BATCH_SIZE = 60;

// A group with fewer icons than this folds away under "More" in the
// sidebar, so the list starts with the big ones.
const FOLD_BELOW = 100;

// What a newcomer could type, under the search field. Each one finds the
// icons the set is for, in every language of the site.
const EXAMPLES = [
  "heatPump",
  "shutter",
  "robotVacuum",
  "garageDoor",
  "binDay",
] as const;

const { t } = useI18n();
const config = useRuntimeConfig();
const route = useRoute();
const { language, intlLocale } = useSiteLanguage();

// The keywords in other languages, one chunk each. English is in the list.
const translations = import.meta.glob<Record<string, string>>(
  ["../../../../design/icons/keywords/*.json", "!**/en.json"],
  { import: "default" },
);
const translated = ref<Record<string, string>>({});

const catalog = ref<Catalog>();
const failed = ref(false);

const search = ref("");
const group = ref(POPULAR);
const selected = ref<string>();
const limit = ref(BATCH_SIZE);
// Which of the two copy buttons copied last, for as long as the icon is
// the same.
const copied = ref<"name" | "yaml">();
const grid = ref<HTMLElement>();

// The look of the grid: on a dark dashboard, and on tiles.
const dark = ref(false);
const tiled = ref(false);
const showFolded = ref(false);

// The panel comes from the side where there is room for it next to the
// grid, from the bottom where there is not.
const wide = useMediaQuery("(min-width: 1024px)");

// The number in the headline: from the build, so it is in the page before
// the icons load, then from the icons themselves.
const iconCount = computed(() => {
  const count =
    catalog.value?.icons.length ?? Number(config.public.iconCount ?? 0);
  return count ? count.toLocaleString(intlLocale.value) : undefined;
});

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

// The popular icons are where the browser starts, not a place to search
// in: a search there goes through all of them.
function inGroup(icon: Icon): boolean {
  return (
    group.value === ALL || group.value === POPULAR || icon.group === group.value
  );
}

const popular = computed<Icon[]>(() => {
  const byName = new Map(
    (catalog.value?.icons ?? []).map((icon) => [icon.name, icon]),
  );
  return (catalog.value?.popular ?? [])
    .map((name) => byName.get(name))
    .filter((icon): icon is Icon => icon !== undefined);
});

// The name a person reads, on the English page only. See the top.
const showLabels = computed(() => language.value === DEFAULT_LANGUAGE);

function labelOf(icon: Icon): string | undefined {
  return showLabels.value ? icon.label : undefined;
}

/** The thing twins share, as the line above them in the grid says it. */
function thingOf(icon: Icon): string {
  const thing = icon.twin ?? icon.name;
  // The label of a twin is the thing, then its state after a comma. The
  // thing itself, when it is drawn, has no comma.
  const label = labelOf(icon);
  return label ? label.split(", ")[0]! : thing;
}

/** What tells a twin from the others: its state, or its name. */
function stateOf(icon: Icon): string {
  const label = labelOf(icon);
  if (!label) {
    return icon.name;
  }

  return label.split(", ")[1] ?? label;
}

function twinsOf(icon: Icon): Icon[] {
  if (!icon.twin) {
    return [];
  }

  return (catalog.value?.icons ?? []).filter(
    (other) => other.twin === icon.twin && other.group === icon.group,
  );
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
    return group.value === POPULAR
      ? popular.value
      : (catalog.value?.icons ?? []).filter(inGroup);
  }

  const words = query.split(/[\s-]+/).filter(Boolean);
  const hyphenated = words.join("-");

  const ranked: { icon: Icon; rank: number }[] = [];
  for (const item of searchable.value) {
    if (
      (item.icon.group !== "mdi" && !inGroup(item.icon)) ||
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
  if (name === POPULAR) {
    return popular.value.length;
  }

  return (catalog.value?.icons ?? []).filter(
    (icon) => name === ALL || icon.group === name,
  ).length;
}

const groupIcons: Record<string, string> = {
  popular: "i-mdi-star",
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

// The popular ones and all of them first, then the groups, biggest first.
// The small ones fold away, unless the one on screen is one of them.
const groups = computed(() => {
  const describe = (name: string, label: string) => {
    const count = countIn(name);
    return {
      name,
      label,
      count,
      icon: groupIcons[name] ?? "i-mdi-shape-outline",
      small: name !== POPULAR && name !== ALL && count < FOLD_BELOW,
    };
  };

  const bySize = (catalog.value?.groups ?? [])
    .map((name) => describe(name, t(`icons.groups.${name}`)))
    .sort((a, b) => b.count - a.count);

  return [
    describe(POPULAR, t("icons.popular")),
    describe(ALL, t("icons.all")),
    ...bySize,
  ];
});

const foldedCount = computed(
  () => groups.value.filter((item) => item.small).length,
);

// A small group on screen, like from a link to it, shows where it is.
watch([groups, group], ([items, name]) => {
  if (items.some((item) => item.small && item.name === name)) {
    showFolded.value = true;
  }
});

const visible = computed(() => shown.value.slice(0, limit.value));

// Twins sit together in the list already. Browsing a group, the grid says
// so: a line with their thing above them, and a fresh row after them. A
// search keeps its ranking, and the popular icons their order, so neither
// gets the lines.
const tiles = computed<Tile[]>(() => {
  const grouped = !search.value.trim() && group.value !== POPULAR;
  let previous: Icon | undefined;

  return visible.value.map((icon, index) => {
    const tile: Tile = { icon, index };
    if (grouped) {
      const sameTwin =
        previous?.twin !== undefined &&
        previous.twin === icon.twin &&
        previous.group === icon.group;
      if (icon.twin && !sameTwin) {
        tile.heading = thingOf(icon);
      } else if (!icon.twin && previous?.twin) {
        tile.breaks = true;
      }
    }

    previous = icon;
    return tile;
  });
});

// Where to ask for an icon nobody drew yet, with what was searched for.
const askUrl = computed(() => {
  const query = search.value.trim();
  const parameters = new URLSearchParams({
    category: "ideas",
    title: `Icon: ${query}`,
    body: `I searched the icon browser on spook.boo for "${query}" and found nothing.\n\nWhat I would use it for:\n`,
  });
  return `${ASK_FOR_ICON}?${parameters}`;
});

watch([search, group], () => {
  limit.value = BATCH_SIZE;
});

let opener: HTMLButtonElement | undefined;

function openIcon(event: MouseEvent, name: string): void {
  opener = event.currentTarget as HTMLButtonElement;
  selected.value = name;
}

function restoreFocus(event: Event): void {
  if (opener?.isConnected) {
    event.preventDefault();
    opener.focus({ preventScroll: true });
  }
}

async function showMore(): Promise<void> {
  const firstNew = visible.value.length;
  limit.value += BATCH_SIZE;
  await nextTick();
  grid.value?.querySelectorAll("button")[firstNew]?.focus();
}

/**
 * The button on the row above or below, where the eye goes: the same column
 * where that row has one, else the nearest in it. Counting columns in button
 * order goes wrong once a twin heading starts a row of its own.
 *
 * `distance` is how far to go: 0 for the next row, a page for Page Up and
 * Page Down, which take the row closest to that far.
 */
function rowNeighbour(
  buttons: HTMLButtonElement[],
  from: HTMLButtonElement,
  direction: 1 | -1,
  distance: number,
): HTMLButtonElement | undefined {
  const centre = (box: DOMRect) => ({
    x: box.left + box.width / 2,
    y: box.top + box.height / 2,
  });
  const start = centre(from.getBoundingClientRect());
  const half = from.getBoundingClientRect().height / 2;

  // Each button past the current row, with how far down or up it is.
  const beyond = buttons
    .map((button) => ({ button, at: centre(button.getBoundingClientRect()) }))
    .filter(({ at }) => (at.y - start.y) * direction > half);
  if (!beyond.length) {
    return undefined;
  }

  // The row: the next one, or the one closest to a page away.
  const offsets = beyond.map(({ at }) => Math.abs(at.y - start.y));
  const wanted = distance
    ? offsets.reduce((best, offset) =>
        Math.abs(offset - distance) < Math.abs(best - distance) ? offset : best,
      )
    : Math.min(...offsets);
  const row = beyond.filter(
    ({ at }) => Math.abs(Math.abs(at.y - start.y) - wanted) < half,
  );

  return row.reduce((best, candidate) =>
    Math.abs(candidate.at.x - start.x) < Math.abs(best.at.x - start.x)
      ? candidate
      : best,
  ).button;
}

function moveFocus(event: KeyboardEvent, index: number): void {
  if (!grid.value) return;
  const buttons = [...grid.value.querySelectorAll("button")];
  const from = buttons[index];
  if (!from) return;

  const last = buttons.length - 1;
  const steps: Record<string, () => HTMLButtonElement | undefined> = {
    ArrowRight: () => buttons[Math.min(last, index + 1)],
    ArrowLeft: () => buttons[Math.max(0, index - 1)],
    ArrowDown: () => rowNeighbour(buttons, from, 1, 0),
    ArrowUp: () => rowNeighbour(buttons, from, -1, 0),
    PageDown: () => rowNeighbour(buttons, from, 1, window.innerHeight),
    PageUp: () => rowNeighbour(buttons, from, -1, window.innerHeight),
    Home: () => buttons[0],
    End: () => buttons[last],
  };
  const step = steps[event.key];
  if (!step) return;

  event.preventDefault();
  step()?.focus();
}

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

watch(selected, () => {
  copied.value = undefined;
});

/** The line that puts the icon on an entity, a card or a badge. */
function yamlOf(name: string): string {
  return `icon: ${fullName(name)}`;
}

async function copy(what: "name" | "yaml"): Promise<void> {
  const name = current.value?.name;
  if (!name) {
    return;
  }

  try {
    await navigator.clipboard.writeText(
      what === "name" ? fullName(name) : yamlOf(name),
    );
    // Another icon picked while the clipboard was busy did not get copied.
    copied.value = selected.value === name ? what : undefined;
  } catch {
    // A browser that does not allow it: the text is right there to select.
  }
}

// An example searches every group, not only the one that happens to be on
// screen.
function runExample(term: string): void {
  if (group.value !== POPULAR && group.value !== ALL) {
    group.value = ALL;
  }

  search.value = term;
}

// The panel leaves the page usable: selecting another icon in the grid
// shows that one, it does not close the panel. The close button and Escape
// do.
function keepOpen(event: Event): void {
  event.preventDefault();
}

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
  set("group", group.value === POPULAR ? undefined : group.value);
  set("icon", selected.value);
  window.history.replaceState(window.history.state, "", url);
});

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
  // another one, the address decides: what it says, or the popular ones.
  const wantedGroup = wanted("group");
  if (group.value === groupBeforeLoading) {
    group.value =
      wantedGroup &&
      (wantedGroup === ALL || catalog.value.groups.includes(wantedGroup))
        ? wantedGroup
        : POPULAR;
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
  }
});
</script>

<template>
  <div
    id="icon-browser"
    class="not-prose scroll-mt-24 text-left text-base text-default not-italic"
  >
    <div class="py-8 sm:py-12">
      <div class="flex items-center justify-between gap-4">
        <p class="font-mono text-xs tracking-[0.1em] text-primary uppercase">
          {{ t("nav.icons") }}
        </p>
        <slot name="links" />
      </div>
      <h1
        class="mt-3 max-w-4xl text-4xl font-bold text-balance text-highlighted sm:text-5xl"
      >
        {{
          iconCount ? t("icons.headline", { count: iconCount }) : t("nav.icons")
        }}
      </h1>
      <p class="mt-4 max-w-2xl text-lg text-pretty text-muted">
        {{ t("icons.intro") }}
      </p>

      <UInput
        v-model="search"
        type="search"
        icon="i-mdi-magnify"
        size="xl"
        :placeholder="t('icons.placeholder')"
        :aria-label="t('icons.searchLabel')"
        aria-controls="icon-browser-grid"
        class="mt-8 w-full max-w-3xl"
      />
      <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span class="text-muted">{{ t("icons.try") }}</span>
        <UButton
          v-for="example in EXAMPLES"
          :key="example"
          size="sm"
          color="neutral"
          variant="soft"
          aria-controls="icon-browser-grid"
          @click="runExample(t(`icons.examples.${example}`))"
        >
          {{ t(`icons.examples.${example}`) }}
        </UButton>
      </div>
    </div>

    <!-- With the panel open on a desktop, the grid makes room for the part
         of the panel that lies over it: its width, less the margin of the
         page. So no icon hides under it. -->
    <div
      class="relative lg:min-h-[65vh] lg:pl-64"
      :class="{
        'lg:pr-[max(0px,calc(24rem_-_max(0px,(100vw_-_var(--ui-container))/2)_-_2rem))]':
          current,
      }"
    >
      <div
        role="group"
        :aria-label="t('icons.groupsLabel')"
        class="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6 lg:absolute lg:inset-y-0 lg:left-0 lg:mx-0 lg:w-60 lg:flex-col lg:overflow-y-auto lg:px-0 lg:pr-3 lg:pb-0"
      >
        <template v-for="item in groups" :key="item.name">
          <UButton
            v-if="!item.small"
            class="shrink-0 whitespace-nowrap"
            :icon="item.icon"
            size="xs"
            :color="group === item.name ? 'primary' : 'neutral'"
            :variant="group === item.name ? 'solid' : 'outline'"
            :aria-pressed="group === item.name"
            @click="group = item.name"
          >
            {{ item.label }}
            <span class="ml-auto font-mono opacity-70">{{ item.count }}</span>
          </UButton>
        </template>

        <!-- The small groups fold away on a desktop only: on a phone, the
             row scrolls sideways anyway. -->
        <UButton
          v-if="foldedCount"
          class="hidden shrink-0 lg:flex"
          size="xs"
          color="neutral"
          variant="ghost"
          :trailing-icon="
            showFolded ? 'i-mdi-chevron-up' : 'i-mdi-chevron-down'
          "
          :aria-expanded="showFolded"
          aria-controls="icon-browser-small-groups"
          @click="showFolded = !showFolded"
        >
          {{ t("icons.more", { count: foldedCount }) }}
        </UButton>
        <div
          id="icon-browser-small-groups"
          class="contents"
          :class="{ 'lg:hidden': !showFolded }"
        >
          <template v-for="item in groups" :key="item.name">
            <UButton
              v-if="item.small"
              class="shrink-0 whitespace-nowrap"
              :icon="item.icon"
              size="xs"
              :color="group === item.name ? 'primary' : 'neutral'"
              :variant="group === item.name ? 'solid' : 'outline'"
              :aria-pressed="group === item.name"
              @click="group = item.name"
            >
              {{ item.label }}
              <span class="ml-auto font-mono opacity-70">{{ item.count }}</span>
            </UButton>
          </template>
        </div>
      </div>

      <div
        class="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 lg:mt-0"
      >
        <div class="flex flex-col gap-1">
          <p v-if="!search.trim()" class="text-sm text-muted">
            {{ t("icons.browseHint") }}
          </p>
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
        <div class="flex items-center gap-5">
          <USwitch v-model="dark" size="sm" :label="t('icons.dark')" />
          <USwitch v-model="tiled" size="sm" :label="t('icons.tile')" />
        </div>
      </div>

      <!-- Dark is the look of a dark dashboard, whatever the site is in:
           the class gives the grid the colours of the dark site. -->
      <div
        id="icon-browser-grid"
        ref="grid"
        role="group"
        :aria-label="t('icons.label')"
        class="mt-4 grid"
        :class="[
          tiled
            ? 'grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2'
            : 'grid-cols-[repeat(auto-fill,minmax(6rem,1fr))]',
          dark ? 'dark rounded-xl bg-[#111111] p-3 text-default' : '',
        ]"
      >
        <template v-for="tile in tiles" :key="tile.icon.name">
          <p
            v-if="tile.heading"
            class="col-span-full mt-4 border-t border-default pt-3 text-xs font-semibold text-muted first:mt-0 first:border-t-0 first:pt-0"
            :class="{ 'font-mono': !showLabels }"
          >
            {{ tile.heading }}
          </p>
          <div
            v-else-if="tile.breaks"
            class="col-span-full mt-4 border-t border-default pt-3"
            aria-hidden="true"
          />
          <button
            type="button"
            class="text-highlighted focus-visible:outline-2 focus-visible:outline-primary"
            :class="
              tiled
                ? 'flex min-h-16 items-center gap-3 rounded-xl border border-default bg-default p-2.5 text-left hover:bg-elevated'
                : 'flex min-h-24 flex-col items-center justify-center gap-1.5 rounded-lg px-1 py-2 text-center hover:bg-elevated'
            "
            aria-haspopup="dialog"
            @keydown="moveFocus($event, tile.index)"
            @click="openIcon($event, tile.icon.name)"
          >
            <span
              v-if="tiled"
              class="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#ff9800]/20 text-[#ff9800]"
            >
              <svg
                viewBox="0 0 24 24"
                class="size-6 fill-current"
                aria-hidden="true"
              >
                <path :d="tile.icon.path" />
              </svg>
            </span>
            <svg
              v-else
              viewBox="0 0 24 24"
              class="size-8 shrink-0 fill-current"
              aria-hidden="true"
            >
              <path :d="tile.icon.path" />
            </svg>
            <span
              :class="
                tiled ? 'flex min-w-0 flex-col items-start gap-0.5' : 'contents'
              "
            >
              <span
                v-if="labelOf(tile.icon)"
                class="line-clamp-2 text-xs/tight [overflow-wrap:anywhere] text-highlighted"
              >
                {{ labelOf(tile.icon) }}
              </span>
              <span
                class="line-clamp-2 font-mono text-[10px]/tight [overflow-wrap:anywhere] text-muted"
              >
                {{ tile.icon.name.replace(/^mdi:/, "") }}
              </span>
              <UBadge
                v-if="search.trim()"
                :color="tile.icon.group === 'mdi' ? 'neutral' : 'primary'"
                variant="subtle"
                size="sm"
              >
                {{ tile.icon.group === "mdi" ? "MDI" : "Spook" }}
              </UBadge>
            </span>
          </button>
        </template>
      </div>
      <p v-if="catalog && !shown.length" class="py-12 text-center text-muted">
        {{ t("icons.none", { query: search.trim() }) }}
        <ULink
          :to="outboundLink(askUrl)"
          target="_blank"
          class="text-primary underline"
        >
          {{ t("icons.ask") }}
        </ULink>
      </p>
      <div
        v-if="visible.length < shown.length"
        class="mt-6 flex justify-center"
      >
        <UButton color="neutral" variant="outline" @click="showMore">{{
          t("icons.showMore")
        }}</UButton>
      </div>
    </div>

    <USlideover
      :open="!!current"
      :modal="false"
      :overlay="false"
      :side="wide ? 'right' : 'bottom'"
      :content="{ onCloseAutoFocus: restoreFocus, onInteractOutside: keepOpen }"
      :title="
        current ? (labelOf(current) ?? fullName(current.name)) : undefined
      "
      :ui="{
        content: wide
          ? 'sm:max-w-sm'
          : 'max-h-[60vh] rounded-t-2xl shadow-lg ring ring-default',
      }"
      @update:open="
        (open) => {
          if (!open) selected = undefined;
        }
      "
    >
      <template #body>
        <div v-if="current" class="flex flex-col gap-6">
          <!-- Where it will live: as it is, on a tile of a light dashboard,
               and on one of a dark dashboard. The tiles keep their own
               colours, whatever the site is in. -->
          <div class="grid grid-cols-3 gap-2">
            <figure class="flex flex-col gap-1.5">
              <div
                class="flex aspect-square items-center justify-center rounded-lg border border-default"
              >
                <svg
                  viewBox="0 0 24 24"
                  class="size-16 fill-current text-highlighted"
                  role="img"
                  :aria-label="fullName(current.name)"
                >
                  <path :d="current.path" />
                </svg>
              </div>
              <figcaption class="text-center text-xs text-muted">
                {{ t("icons.previewLarge") }}
              </figcaption>
            </figure>
            <figure
              v-for="look in ['light', 'dark'] as const"
              :key="look"
              class="flex flex-col gap-1.5"
            >
              <div
                class="flex aspect-square items-center justify-center rounded-lg p-2 ring ring-default"
                :class="look === 'light' ? 'bg-[#fafafa]' : 'bg-[#111111]'"
                aria-hidden="true"
              >
                <div
                  class="flex w-full flex-col items-center gap-1 rounded-xl border px-1.5 py-2 text-center"
                  :class="
                    look === 'light'
                      ? 'border-[#e0e0e0] bg-white'
                      : 'border-[#2c2c2c] bg-[#1c1c1c]'
                  "
                >
                  <span
                    class="flex size-9 items-center justify-center rounded-full bg-[#ff9800]/20 text-[#ff9800]"
                  >
                    <svg viewBox="0 0 24 24" class="size-6 fill-current">
                      <path :d="current.path" />
                    </svg>
                  </span>
                  <span
                    class="w-full truncate text-[11px]/tight font-medium"
                    :class="
                      look === 'light' ? 'text-[#212121]' : 'text-[#e1e1e1]'
                    "
                  >
                    {{ thingOf(current).replace(/^mdi:/, "") }}
                  </span>
                  <span
                    v-if="current.twin"
                    class="w-full truncate text-[10px]/tight"
                    :class="
                      look === 'light' ? 'text-[#727272]' : 'text-[#9b9b9b]'
                    "
                  >
                    {{ stateOf(current) }}
                  </span>
                </div>
              </div>
              <figcaption class="text-center text-xs text-muted">
                {{
                  look === "light"
                    ? t("icons.previewTile")
                    : t("icons.previewDark")
                }}
              </figcaption>
            </figure>
          </div>

          <div class="flex flex-col gap-2">
            <div
              v-for="what in ['name', 'yaml'] as const"
              :key="what"
              class="flex items-center gap-2"
            >
              <code
                class="min-w-0 flex-1 rounded-md bg-elevated px-2 py-1 font-mono text-sm [overflow-wrap:anywhere] text-highlighted select-all"
              >
                {{
                  what === "name"
                    ? fullName(current.name)
                    : yamlOf(current.name)
                }}
              </code>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                class="shrink-0"
                :icon="copied === what ? 'i-mdi-check' : 'i-mdi-content-copy'"
                :aria-label="
                  t('icons.copyName', {
                    name:
                      what === 'name'
                        ? fullName(current.name)
                        : yamlOf(current.name),
                  })
                "
                @click="copy(what)"
              >
                {{ copied === what ? t("icons.copied") : t("icons.copy") }}
              </UButton>
            </div>
            <span class="sr-only" aria-live="polite">
              {{ copied ? t("icons.copied") : "" }}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              v-if="current.group !== 'mdi'"
              color="primary"
              variant="subtle"
              size="sm"
              >Spook</UBadge
            >
            <UBadge color="neutral" variant="soft" size="sm">
              {{
                current.group === "mdi"
                  ? "Material Design Icons"
                  : t(`icons.groups.${current.group}`)
              }}
            </UBadge>
          </div>

          <div v-if="twinsOf(current).length">
            <p class="mb-1.5 text-xs font-semibold text-muted">
              {{ t("icons.twins") }}
            </p>
            <ul class="flex flex-wrap gap-x-2 gap-y-2">
              <li v-for="twin in twinsOf(current)" :key="twin.name">
                <button
                  type="button"
                  class="flex w-20 flex-col items-center gap-1 rounded-md p-1 text-center hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
                  :aria-current="
                    twin.name === current.name ? 'true' : undefined
                  "
                  @click="selected = twin.name"
                >
                  <svg
                    viewBox="0 0 24 24"
                    :class="[
                      'size-8 fill-current',
                      twin.name === current.name
                        ? 'text-primary'
                        : 'text-highlighted',
                    ]"
                    aria-hidden="true"
                  >
                    <path :d="twin.path" />
                  </svg>
                  <span
                    class="text-[11px]/tight [overflow-wrap:anywhere] text-muted"
                  >
                    {{ stateOf(twin) }}
                  </span>
                </button>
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
        </div>
      </template>
    </USlideover>
  </div>
</template>
