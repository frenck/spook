<script setup lang="ts">
/**
 * The search field of X-ray: type a name, get the rooms and devices that
 * have it, pick one to go there. A slash gets here from anywhere in X-ray,
 * outside a field. Not Ctrl K: that is Home Assistant's own search.
 *
 * A combobox: the focus stays in the field, the arrow keys walk the list,
 * Enter opens what is picked, Escape closes the list and then empties the
 * field. A screen reader hears the picked one, and how many were found.
 *
 * It searches the home in the page. On the whole home, the one the page
 * follows, so a device renamed while the list is open is found by its new
 * name right away. Elsewhere, the field asks for the home again every time
 * it gets the focus.
 */
import { keptQuery } from "../../composables/xray-lens";
import {
  fetchXrayOverview,
  type XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { useFollowedXrayOverview } from "../../composables/xray";
import { useHass } from "../../hass";
import { readHome } from "../../xray";
import { placesOf, searchHome, SHOWN, type Found } from "../../xray-search";
import SpookGhost from "../SpookGhost.vue";
import XrayIcon from "./XrayIcon.vue";

withDefaults(
  defineProps<{
    /** Which side of the field the list lines up with, on a wide screen. */
    align?: "start" | "end";
  }>(),
  { align: "start" },
);

const t = useStrings();
const hass = useHass();
const route = useRoute();
const router = useRouter();
const id = useId();
const field = useTemplateRef<HTMLInputElement>("field");

const query = ref("");
const open = ref(false);
const picked = ref(0);

const followed = useFollowedXrayOverview();
const ownRead = ref<XrayOverview>();
const reading = ref<"idle" | "busy" | "failed">("idle");

/**
 * Reads the home again, at most one read at a time. From nothing: what an
 * earlier read found is not shown as if it were now, also not when this one
 * fails. Only the answer to the latest ask counts.
 */
let asked = 0;
const read = async () => {
  asked += 1;
  // Asked again while a read is out: it asks once more when it is back.
  if (reading.value === "busy") {
    return;
  }

  ownRead.value = undefined;
  reading.value = "busy";
  for (;;) {
    const askedNow = asked;
    try {
      const answer = await fetchXrayOverview(hass.value);
      if (askedNow === asked) {
        ownRead.value = answer;
        reading.value = "idle";
        return;
      }
    } catch {
      if (askedNow === asked) {
        reading.value = "failed";
        return;
      }
    }
  }
};

const overview = computed(() => followed.value ?? ownRead.value);
const home = computed(() =>
  overview.value ? readHome(overview.value) : undefined,
);
const findings = computed(() =>
  home.value
    ? searchHome(home.value, query.value, () => placesOf(hass.value.states))
    : undefined,
);

/** What the list offers, in the order the arrow keys walk it. */
const options = computed((): Found[] =>
  findings.value
    ? [
        ...findings.value.areas,
        ...findings.value.devices,
        ...findings.value.places,
      ]
    : [],
);

const typed = computed(() => query.value.trim() !== "");
const expanded = computed(() => open.value && typed.value);
const optionId = (index: number) => `${id}-option-${index}`;

// A new word starts at the top again.
watch(query, () => {
  picked.value = 0;
  open.value = true;
});

// A home that changed under the list can leave fewer options than the
// picked one: the last one is picked then.
watch(
  () => options.value.length,
  (count) => {
    if (picked.value >= count) {
      picked.value = Math.max(count - 1, 0);
    }
  },
);

// The whole home stopped following, like when Spook went away: the list
// reads the home itself, so it can say when that fails too.
watch(followed, (now, before) => {
  if (!now && before && open.value) {
    void read();
  }
});

// The arrow keys can walk past the bottom of the list: it follows.
watch(picked, async (index) => {
  await nextTick();
  document
    .getElementById(optionId(index))
    ?.scrollIntoView({ block: "nearest" });
});

const onFocus = () => {
  open.value = true;
  if (!followed.value) {
    void read();
  }
};

const go = (found: Found) => {
  query.value = "";
  open.value = false;
  // Out of the field, so the page that opens takes the focus, the way it
  // does after any other link.
  field.value?.blur();
  // In the view it was found in, the way every other link in X-ray goes.
  void router.push({
    path: found.path,
    query: keptQuery(route.query),
  });
};

const onKeydown = (event: KeyboardEvent) => {
  // Keys that put together a character, like Japanese, are the typing's.
  if (event.isComposing) {
    return;
  }

  const count = options.value.length;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!expanded.value) {
      open.value = true;
      return;
    }
    if (count > 0) {
      const step = event.key === "ArrowDown" ? 1 : -1;
      picked.value = (picked.value + step + count) % count;
    }
    return;
  }

  if (event.key === "Enter") {
    if (expanded.value && failed.value) {
      event.preventDefault();
      void read();
      return;
    }

    const found = expanded.value ? options.value[picked.value] : undefined;
    if (found) {
      event.preventDefault();
      go(found);
    }
    return;
  }

  if (event.key === "Escape") {
    if (!expanded.value && !typed.value) {
      return;
    }
    // Ours, not the page's: a room closes its open device on Escape too.
    event.preventDefault();
    event.stopPropagation();
    if (expanded.value) {
      open.value = false;
    } else {
      query.value = "";
      open.value = false;
    }
  }
};

/** Whether typing goes somewhere already, like into a field. */
const typingInto = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest("input, textarea, select, [contenteditable]") !== null);

// A slash, from anywhere in X-ray but a field: into the field, with what
// was typed before selected, so typing replaces it. Shift is fine: some
// keyboards need it for a slash.
const onShortcut = (event: KeyboardEvent) => {
  if (
    event.key !== "/" ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    typingInto(event.target)
  ) {
    return;
  }

  event.preventDefault();
  field.value?.focus();
  field.value?.select();
};
onMounted(() => document.addEventListener("keydown", onShortcut));
onBeforeUnmount(() => document.removeEventListener("keydown", onShortcut));

/** Where a device is, in words: its room and floor. */
const whereOf = (found: Found): string => {
  if (found.kind === "area") {
    return found.floor ?? "";
  }
  if (found.kind === "place") {
    return t(`xray.uses.place.kind.${found.place.kind}`);
  }
  if (found.area === null) {
    return t("xray.search.no_room");
  }
  return found.floor === null ? found.area : `${found.area} · ${found.floor}`;
};

/** What a device is doing, when that needs a look. */
const tagOf = (found: Found) => {
  if (found.kind !== "device") {
    return undefined;
  }

  const { mark, battery } = found.device;
  if (mark === "unreachable") {
    return {
      tone: "bad",
      icon: "i-mdi-lan-disconnect",
      text: t("xray.list.badge.unreachable"),
    };
  }
  if (mark === "low") {
    return {
      tone: "warn",
      icon: "i-mdi-battery-alert-variant-outline",
      text:
        battery === null
          ? t("xray.list.badge.low")
          : t("xray.list.badge.level", { level: battery }),
    };
  }
  if (mark === "off") {
    return {
      tone: "plain",
      icon: "i-mdi-power-plug-off-outline",
      text: t("xray.list.badge.off"),
    };
  }
  return undefined;
};

/** The groups of the list, with where each starts in the walk. */
const groups = computed(() => {
  const found = findings.value;
  if (!found) {
    return [];
  }

  return [
    {
      key: "areas",
      title: t("xray.search.rooms"),
      items: found.areas,
      total: found.total.areas,
      shown: SHOWN.areas,
      start: 0,
    },
    {
      key: "devices",
      title: t("xray.search.devices"),
      items: found.devices,
      total: found.total.devices,
      shown: SHOWN.devices,
      start: found.areas.length,
    },
    {
      key: "places",
      title: t("xray.search.places"),
      items: found.places,
      total: found.total.places,
      shown: SHOWN.places,
      start: found.areas.length + found.devices.length,
    },
  ].filter((group) => group.items.length > 0);
});

/** No home to search, as the read of it failed. Not "nothing found". */
const failed = computed(() => !findings.value && reading.value === "failed");

/** What a screen reader hears, once the typing stops changing the list. */
const heard = computed(() => {
  if (!expanded.value) {
    return "";
  }
  if (!findings.value) {
    return failed.value ? t("xray.problems.failed") : t("xray.loading");
  }
  const { total } = findings.value;
  if (total.areas + total.devices + total.places === 0) {
    return t("xray.search.none_title");
  }
  return total.places === 0
    ? t("xray.search.found", { areas: total.areas, devices: total.devices })
    : t("xray.search.found_places", {
        areas: total.areas,
        devices: total.devices,
        places: total.places,
      });
});
</script>

<template>
  <div class="xray xray-search" data-xray-search @focusout="open = false">
    <div class="xray-search-field">
      <UIcon name="i-mdi-magnify" class="size-4.5 shrink-0 text-muted" />
      <input
        ref="field"
        v-model="query"
        type="text"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('xray.search.placeholder')"
        :aria-label="t('xray.search.label')"
        aria-autocomplete="list"
        :aria-expanded="expanded"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="
          expanded && options.length > 0 ? optionId(picked) : undefined
        "
        aria-keyshortcuts="/"
        data-xray-search-field
        @focus="onFocus"
        @keydown="onKeydown"
      />
      <kbd class="xray-search-key" aria-hidden="true">/</kbd>
    </div>

    <!-- Pressed, the popup keeps the focus in the field: it is the field's. -->
    <div
      v-show="expanded"
      class="xray-search-popup"
      :data-align="align"
      data-xray-search-popup
      @mousedown.prevent
    >
      <!--
        The button is for the pointer. The keyboard stays in the field, where
        Enter tries again: Tab would leave the field and close the list.
      -->
      <div v-if="failed" class="xray-search-note" data-xray-search-failed>
        <p>{{ t("xray.problems.failed") }}</p>
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          icon="i-mdi-refresh"
          tabindex="-1"
          :label="t('xray.try_again')"
          data-xray-search-retry
          @click="read"
        />
      </div>
      <p
        v-else-if="!findings"
        class="xray-search-note"
        data-xray-search-looking
      >
        {{ t("xray.loading") }}
      </p>

      <div
        v-else-if="options.length === 0"
        class="xray-search-none"
        data-xray-search-none
      >
        <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="48" />
        <p class="font-semibold text-highlighted">
          {{ t("xray.search.none_title") }}
        </p>
        <p class="text-muted">{{ t("xray.search.none_text") }}</p>
      </div>

      <div
        :id="`${id}-list`"
        role="listbox"
        :aria-label="t('xray.search.label')"
        data-xray-search-list
      >
        <div
          v-for="group in groups"
          :key="group.key"
          role="group"
          :aria-labelledby="`${id}-${group.key}`"
          :data-xray-search-group="group.key"
        >
          <!-- Heard as the name of the group, not as a line of its own. -->
          <p
            :id="`${id}-${group.key}`"
            class="xray-search-title"
            aria-hidden="true"
          >
            {{ group.title }}
            <span class="font-normal text-(--xray-muted)">
              <span class="text-dimmed">·</span>
              {{ group.total }}
            </span>
          </p>
          <div
            v-for="(found, index) in group.items"
            :id="optionId(group.start + index)"
            :key="found.id"
            role="option"
            class="xray-search-option"
            :aria-selected="group.start + index === picked"
            :data-xray-search-option="found.id"
            @click="go(found)"
            @mousemove="picked = group.start + index"
          >
            <XrayIcon
              v-if="found.kind === 'area'"
              :name="areaIcon(found.icon)"
              class="size-4.5 shrink-0 text-muted"
            />
            <UIcon
              v-else-if="found.kind === 'place'"
              :name="
                found.place.kind === 'automation'
                  ? 'i-mdi-robot-outline'
                  : 'i-mdi-script-text-outline'
              "
              class="size-4.5 shrink-0 text-muted"
            />
            <span v-else class="xray-search-dot" aria-hidden="true">
              <span class="xray-square" :data-mark="found.device.mark" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate font-semibold text-highlighted">
                <template v-for="(part, at) in found.name" :key="at">
                  <mark v-if="part.hit">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
              <span
                v-if="whereOf(found)"
                class="block truncate text-xs text-muted"
              >
                {{ whereOf(found) }}
              </span>
            </span>
            <span
              v-if="tagOf(found)"
              class="xray-tag"
              :data-tone="tagOf(found)!.tone"
            >
              <UIcon :name="tagOf(found)!.icon" class="size-3" />
              {{ tagOf(found)!.text }}
            </span>
            <span v-else-if="found.kind === 'area'" class="text-xs text-muted">
              {{ t("xray.floor_devices", { count: found.devices }) }}
            </span>
          </div>
          <p
            v-if="group.total > group.shown"
            class="xray-search-more"
            aria-hidden="true"
          >
            {{
              t("xray.search.more", { shown: group.shown, total: group.total })
            }}
          </p>
        </div>
      </div>

      <p v-if="options.length > 0" class="xray-search-keys" aria-hidden="true">
        <span><kbd>↑</kbd><kbd>↓</kbd> {{ t("xray.search.keys.move") }}</span>
        <span><kbd>Enter</kbd> {{ t("xray.search.keys.open") }}</span>
        <span><kbd>Esc</kbd> {{ t("xray.search.keys.close") }}</span>
      </p>
    </div>

    <p class="sr-only" role="status">{{ heard }}</p>
  </div>
</template>
