<script setup lang="ts">
/**
 * Icons: every icon Home Assistant can draw, in one grid. Its own
 * Material Design Icons, Spook's, yours from `spook/icons/`, and any set
 * somebody added. Search by name and keyword, filter by set, open one to
 * see it big and copy its name. The files in `spook/icons/` that are no
 * icon are listed with why.
 *
 * Your own `my:` icons can change from their detail: keywords, name,
 * delete. Every other set is only to look at.
 *
 * SVG files dropped anywhere on the tab, or picked, become yours: Spook
 * cleans them, and saves them in `spook/icons/` as `my:` icons. So does an
 * icon taken from Iconify, searched for on the tab. A file
 * there that Spook cannot use gets cleaned up the same way, opened by
 * `?clean=<file>`, which is where its repair sends you.
 *
 * Compose makes a new icon of yours from any icon, with steps like off or a
 * badge: opened on an icon by `?compose=<icon>`, and on the recipe of one
 * of your composed icons by `?recompose=<name>`, to change it.
 *
 * Where an icon is used shows on its detail, and the grid can show only
 * the icons something in the home uses. Asked once per visit.
 *
 * Thousands of icons, so the grid is virtual: only the rows on screen
 * exist. The search, the set and the icon that is open are in the address,
 * so a search is a link.
 */
import { referralLink } from "@spook/shared/referral";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  unref,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute, useRouter, type LocationQueryValue } from "vue-router";
import HomeAssistantIcon from "../components/HomeAssistantIcon.vue";
import IconCompose from "../components/IconCompose.vue";
import IconDetail from "../components/IconDetail.vue";
import IconifySearch from "../components/IconifySearch.vue";
import IconUploads from "../components/IconUploads.vue";
import PanelCard from "../components/PanelCard.vue";
import { useIconBrowser } from "../composables/icon-browser";
import { useIconUsages } from "../composables/icon-usages";
import { useStrings } from "../composables/strings";
import type { ComposeStart } from "../icon-composing";
import type { ExistingIcons } from "../icon-uploads";
import { useHass } from "../hass";
import { canDraw } from "../home-assistant-icons";
import {
  browsedIcons,
  columnsFor,
  filterIcons,
  iconSetsOf,
  LOCAL_PREFIX,
  TILE_HEIGHT,
  tileAfterKey,
  TILE_GAP,
} from "../icon-browser";
import { iconsInUse } from "../icon-usages";

const DOCUMENTATION = referralLink("https://spook.boo/icons#your-own-icons");

// Where the folder is, until Spook says so itself.
const FOLDER = "spook/icons";

// How long typing waits before it searches, in milliseconds.
const SEARCH_AFTER = 100;

// The sets the page has a name for. Any other goes by its prefix.
const KNOWN_SETS = ["mdi", "spook", LOCAL_PREFIX];

const t = useStrings();
const hass = useHass();
const route = useRoute();
const router = useRouter();
const { options, local, loaded, problem, readLocal } = useIconBrowser();
const { usages, failed: usagesFailed, readUsages } = useIconUsages();

const textOf = (value: LocationQueryValue | LocationQueryValue[]) =>
  typeof value === "string" ? value : "";

/** Changes the address without a step back for every letter typed. */
const replaceQuery = (changes: Record<string, string | undefined>) => {
  const query = { ...route.query, ...changes };
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "") {
      delete query[key];
    }
  }
  void router.replace({ query });
};

const icons = computed(() =>
  browsedIcons(options.value, local.value?.icons ?? []),
);
const sets = computed(() => iconSetsOf(icons.value));

// What is typed, and what is searched: the same, a moment later.
const typed = ref(textOf(route.query.q));
const search = ref(typed.value);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(typed, (value) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    search.value = value;
    replaceQuery({ q: value.trim() || undefined });
  }, SEARCH_AFTER);
});
// Back and forward change the address, and with it the search.
watch(
  () => route.query.q,
  (value) => {
    const text = textOf(value);
    if (text.trim() !== search.value.trim()) {
      clearTimeout(searchTimer);
      typed.value = text;
      search.value = text;
    }
  },
);

// A set in the address that is not here, like one removed since, is all.
const set = computed(() => {
  const prefix = textOf(route.query.set);
  return sets.value.some((found) => found.prefix === prefix)
    ? prefix
    : undefined;
});
const pickSet = (prefix: string | undefined) => replaceQuery({ set: prefix });

const setName = (prefix: string) =>
  KNOWN_SETS.includes(prefix)
    ? t(`icons_page.set_names.${prefix}`)
    : `${prefix}:`;

// Only the icons something in the home uses, by `?used=1`.
const inUse = computed(() => iconsInUse(usages.value));
const onlyUsed = computed(() => route.query.used === "1");
const usedCount = computed(
  () => icons.value.filter((icon) => inUse.value.has(icon.icon)).length,
);
const toggleUsed = () =>
  replaceQuery({ used: onlyUsed.value ? undefined : "1" });

const shown = computed(() =>
  filterIcons(icons.value, {
    search: search.value,
    set: set.value,
    used: onlyUsed.value ? inUse.value : undefined,
  }),
);

const formatted = (count: number) => count.toLocaleString(hass.value.language);

// The icon that is open, by its full name in the address. Right after a
// rename, the list can have the new name before the address does: the
// detail stays open on it meanwhile.
const renamedTo = ref<string>();
const opened = computed(() => {
  const name = textOf(route.query.icon);
  const find = (wanted: string | undefined) =>
    wanted ? icons.value.find((icon) => icon.icon === wanted) : undefined;
  return find(name) ?? find(renamedTo.value);
});
const detailOpen = computed({
  get: () => opened.value !== undefined,
  set: (open: boolean) => {
    if (!open) {
      replaceQuery({ icon: undefined });
    }
  },
});
const openIcon = (name: string) => replaceQuery({ icon: name });

// After a change, the folder as it is now. A renamed icon stays open under
// its new name, a deleted one closes.
const onRenamed = async (name: string) => {
  renamedTo.value = `${LOCAL_PREFIX}:${name}`;
  // Its uses now count under the new name, the old one drawing it.
  await Promise.all([readLocal(), readUsages()]);
  replaceQuery({ icon: renamedTo.value });
};
watch(
  () => route.query.icon,
  () => {
    renamedTo.value = undefined;
  },
);
const onDeleted = async () => {
  replaceQuery({ icon: undefined });
  await Promise.all([readLocal(), readUsages()]);
};

// Without the dashboard bundle, nothing outside this page draws `spook:`
// and `my:`. The page still shows yours: you have the files regardless.
const notDrawn = computed(
  () =>
    loaded.value &&
    (local.value?.icons.length ?? 0) > 0 &&
    !canDraw(`${LOCAL_PREFIX}:${local.value!.icons[0]!.name}`),
);

// Adding your own: files dropped anywhere on the tab go to the upload card.
const uploads = useTemplateRef<InstanceType<typeof IconUploads>>("uploads");
const existing = computed<ExistingIcons>(() => ({
  icons: local.value?.icons.map((icon) => icon.name) ?? [],
  files: local.value?.unusable.map((file) => file.file) ?? [],
  aliases: Object.fromEntries(
    (local.value?.icons ?? []).flatMap((icon) =>
      (icon.aliases ?? []).map((alias) => [alias, icon.name]),
    ),
  ),
}));
const cleanFile = computed(() => textOf(route.query.clean) || undefined);

const carriesFiles = (event: DragEvent) =>
  event.dataTransfer?.types.includes("Files") ?? false;
const onDragOver = (event: DragEvent) => {
  if (carriesFiles(event)) {
    event.preventDefault();
  }
};
const onDrop = (event: DragEvent) => {
  if (!carriesFiles(event)) {
    return;
  }

  event.preventDefault();
  void uploads.value?.add([...(event.dataTransfer?.files ?? [])]);
};

const cleanUp = (file: string) => {
  replaceQuery({ clean: file });
  void nextTick(() =>
    uploads.value?.$el?.scrollIntoView?.({
      behavior: "smooth",
      block: "start",
    }),
  );
};

// Compose: on an icon, or on the recipe of one of yours, from the address.
const composeCard = useTemplateRef<InstanceType<typeof IconCompose>>("compose");
const composeStart = computed<ComposeStart | undefined>(() => {
  const editing = textOf(route.query.recompose);
  if (editing) {
    const icon = local.value?.icons.find((found) => found.name === editing);
    return icon?.recipe
      ? {
          base: icon.recipe.base,
          steps: icon.recipe.steps,
          editing,
          keywords: icon.keywords ?? [],
        }
      : undefined;
  }

  const base = textOf(route.query.compose);
  return base ? { base } : undefined;
});
const toCompose = (query: Record<string, string | undefined>) => {
  replaceQuery({
    icon: undefined,
    compose: undefined,
    recompose: undefined,
    ...query,
  });
  void nextTick(() =>
    composeCard.value?.$el?.scrollIntoView?.({
      behavior: "smooth",
      block: "start",
    }),
  );
};
// A new icon of yours, saved: it opens, the composer is done.
const onComposed = async (icon: string) => {
  await readLocal();
  replaceQuery({ compose: undefined, recompose: undefined, icon });
};

// The grid: as many columns as fit, every row the same height.
const gridBox = useTemplateRef<HTMLElement>("gridBox");
const scrollArea = useTemplateRef<{
  $el: HTMLElement;
  virtualizer?: unknown;
}>("scrollArea");
const width = ref(0);
const height = ref(0);
const resized = new ResizeObserver(([entry]) => {
  width.value = entry?.contentRect.width ?? 0;
  height.value = entry?.contentRect.height ?? 0;
});
watch(gridBox, (box, before) => {
  if (before) {
    resized.unobserve(before);
  }
  if (box) {
    resized.observe(box);
  }
});
onBeforeUnmount(() => {
  resized.disconnect();
  clearTimeout(searchTimer);
});

const columns = computed(() => columnsFor(width.value));
const rowsOnScreen = computed(() =>
  Math.max(1, Math.floor(height.value / (TILE_HEIGHT + TILE_GAP))),
);

interface GridVirtualizer {
  getVirtualItems: () => { index: number }[];
  scrollToIndex: (index: number, options?: { align?: string }) => void;
}

// Nuxt UI hands out its virtualizer as a ref, unwrapped or not depending on
// who asks: `unref` takes either.
const virtualizer = () =>
  unref(scrollArea.value?.virtualizer) as GridVirtualizer | undefined;

// One stop for the Tab key in the whole grid, moved with the arrows, like
// any grid. The tile last on it, or the first on screen when that one
// scrolled away.
const active = ref(0);
watch(shown, () => {
  active.value = 0;
});
const onScreen = computed(
  () =>
    virtualizer()
      ?.getVirtualItems()
      .map((item) => item.index) ?? [],
);
const tabStop = computed(() =>
  onScreen.value.includes(active.value) ? active.value : onScreen.value[0],
);

const focusTile = async (index: number) => {
  // The tile exists once the grid drew the rows it scrolled to.
  for (let frames = 0; frames < 10; frames++) {
    await nextTick();
    const tile = gridBox.value?.querySelector<HTMLElement>(
      `[data-tile="${index}"]`,
    );
    if (tile) {
      tile.focus();
      return;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
};

const onKey = (event: KeyboardEvent) => {
  const next = tileAfterKey(event.key, active.value, {
    columns: columns.value,
    total: shown.value.length,
    page: rowsOnScreen.value,
  });
  if (next === undefined) {
    return;
  }

  event.preventDefault();
  active.value = next;
  virtualizer()?.scrollToIndex(next, { align: "auto" });
  void focusTile(next);
};
</script>

<template>
  <div class="flex flex-col gap-4" @dragover="onDragOver" @drop="onDrop">
    <p class="text-sm text-muted">{{ t("icons_page.intro") }}</p>

    <UAlert
      v-if="problem"
      color="warning"
      variant="subtle"
      icon="i-mdi-alert-outline"
      :title="t(`icons_page.problems.${problem}`, { folder: FOLDER })"
      data-problem
    />

    <PanelCard
      v-if="local?.unusable.length"
      :title="
        t('icons_page.unusable.title', {
          count: formatted(local.unusable.length),
        })
      "
      icon="i-mdi-file-alert-outline"
      icon-class="text-warning"
      data-unusable
    >
      <p
        class="border-b border-muted px-4 py-3 text-[13px]/snug text-muted sm:px-5"
      >
        {{ t("icons_page.unusable.intro", { folder: local.folder }) }}
      </p>
      <ul>
        <li
          v-for="file in local.unusable"
          :key="file.file"
          class="border-b border-muted px-4 py-3 last:border-b-0 sm:px-5"
          :data-file="file.file"
        >
          <p class="font-mono text-sm break-all text-highlighted">
            {{ file.file }}
          </p>
          <p class="mt-0.5 text-[13px]/snug text-muted">{{ file.reason }}</p>
          <div class="mt-1 flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs text-dimmed">
              {{ t("icons_page.unusable.meant", { icon: file.icon }) }}
            </p>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              icon="i-mdi-auto-fix"
              :data-clean-up="file.file"
              @click="cleanUp(file.file)"
            >
              {{ t("icons_page.unusable.clean_up") }}
            </UButton>
          </div>
        </li>
      </ul>
    </PanelCard>

    <IconUploads
      ref="uploads"
      :existing="existing"
      :folder="local?.folder ?? FOLDER"
      :clean-file="cleanFile"
      @saved="readLocal"
      @cleaned="replaceQuery({ clean: undefined })"
    />

    <IconifySearch :existing="existing" @saved="readLocal" />

    <IconCompose
      ref="compose"
      :start="composeStart"
      :existing="existing"
      @saved="onComposed"
    />

    <p
      v-if="local && !local.folder_exists"
      class="text-[13px]/snug text-muted"
      data-no-folder
    >
      {{ t("icons_page.no_folder", { folder: local.folder }) }}
      <ULink
        :href="DOCUMENTATION"
        target="_blank"
        rel="noopener"
        class="font-medium text-primary underline underline-offset-2"
      >
        {{ t("icons_page.how") }}
      </ULink>
    </p>

    <UAlert
      v-if="notDrawn"
      color="neutral"
      variant="subtle"
      icon="i-mdi-information-outline"
      :title="t('icons_page.not_drawn')"
      data-not-drawn
    />

    <section
      class="overflow-hidden rounded-lg border border-default bg-default shadow-xs"
    >
      <div
        class="flex flex-col gap-3 border-b border-muted px-4 py-3.5 sm:px-5"
      >
        <label for="icon-search" class="sr-only">
          {{ t("icons_page.search") }}
        </label>
        <UInput
          id="icon-search"
          v-model="typed"
          type="search"
          icon="i-mdi-magnify"
          :placeholder="t('icons_page.search_placeholder')"
          autocomplete="off"
          spellcheck="false"
          class="w-full"
          data-search
        />

        <div
          role="group"
          :aria-label="t('icons_page.sets')"
          class="flex flex-wrap gap-1.5"
          data-sets
        >
          <UButton
            size="sm"
            :variant="set === undefined ? 'solid' : 'outline'"
            :color="set === undefined ? 'primary' : 'neutral'"
            :aria-pressed="set === undefined"
            data-set=""
            @click="pickSet(undefined)"
          >
            {{ t("icons_page.all") }}
            <span class="font-normal opacity-80">
              {{ formatted(icons.length) }}
            </span>
          </UButton>
          <UButton
            v-for="found in sets"
            :key="found.prefix"
            size="sm"
            :variant="set === found.prefix ? 'solid' : 'outline'"
            :color="set === found.prefix ? 'primary' : 'neutral'"
            :aria-pressed="set === found.prefix"
            :title="setName(found.prefix)"
            :data-set="found.prefix"
            @click="pickSet(found.prefix)"
          >
            <span class="font-mono">{{ found.prefix }}</span>{{ " " }}
            <span class="font-normal opacity-80">
              {{ formatted(found.count) }}
            </span>
          </UButton>
        </div>

        <div class="flex flex-wrap gap-1.5">
          <UButton
            size="sm"
            :variant="onlyUsed ? 'solid' : 'outline'"
            :color="onlyUsed ? 'primary' : 'neutral'"
            :aria-pressed="onlyUsed"
            icon="i-mdi-home-search-outline"
            :disabled="!usages"
            data-used
            @click="toggleUsed"
          >
            {{ t("icons_page.used_filter") }}
            <span v-if="usages" class="font-normal opacity-80">
              {{ formatted(usedCount) }}
            </span>
          </UButton>
        </div>

        <p class="text-[13px] text-muted" aria-live="polite" data-count>
          <template v-if="!loaded">{{ t("icons_page.loading") }}</template>
          <template v-else-if="shown.length === 0">
            {{ t("icons_page.no_match") }}
          </template>
          <template v-else>
            {{ t("icons_page.count", { count: formatted(shown.length) }) }}
          </template>
        </p>
      </div>

      <div
        ref="gridBox"
        class="h-[min(70dvh,44rem)] min-h-80 px-2 py-2 sm:px-3"
      >
        <UScrollArea
          v-if="loaded && shown.length > 0"
          ref="scrollArea"
          :items="shown"
          :virtualize="{
            lanes: columns,
            estimateSize: TILE_HEIGHT,
            gap: TILE_GAP,
            skipMeasurement: true,
            overscan: 3,
            getItemKey: (index: number) => shown[index]?.icon ?? index,
          }"
          role="list"
          :aria-label="t('shell.tabs.icons')"
          class="h-full"
          data-grid
          @keydown="onKey"
        >
          <template #default="{ item, index }">
            <div
              role="listitem"
              :aria-setsize="shown.length"
              :aria-posinset="index + 1"
              class="h-full"
            >
              <button
                type="button"
                :tabindex="index === tabStop ? 0 : -1"
                :aria-label="item.icon"
                class="flex h-full w-full flex-col items-center justify-center gap-2 rounded-md px-1.5 pt-2 pb-1.5 text-default transition-colors hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
                :data-tile="index"
                :data-icon="item.icon"
                @focus="active = index"
                @click="openIcon(item.icon)"
              >
                <HomeAssistantIcon
                  :icon="item.icon"
                  :drawn="item.drawn"
                  class="size-8"
                />
                <span
                  class="line-clamp-2 w-full text-center text-xs/4 break-words"
                  aria-hidden="true"
                >
                  <span class="text-dimmed">{{ item.prefix }}:</span
                  >{{ item.name }}
                </span>
              </button>
            </div>
          </template>
        </UScrollArea>
      </div>
    </section>

    <IconDetail
      v-model:open="detailOpen"
      :icon="opened"
      :set-name="opened ? setName(opened.prefix) : undefined"
      :folder="local?.folder ?? FOLDER"
      :usages="usages"
      :usages-failed="usagesFailed"
      :existing="existing"
      @changed="readLocal"
      @renamed="onRenamed"
      @deleted="onDeleted"
      @compose="(icon) => toCompose({ compose: icon })"
      @recompose="(name) => toCompose({ recompose: name })"
      @made-mine="onComposed"
    />
  </div>
</template>
