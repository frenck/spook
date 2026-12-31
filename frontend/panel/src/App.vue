<script setup lang="ts">
/**
 * The shell around every page: the bar on top, the greeting, the tabs.
 *
 * X-ray is wider than a page: under the tabs, it gets all the room there
 * is. Behind its own door in the sidebar, it gets a bar of its own, and no
 * tabs: X-ray alone. Either way, X-ray's search comes along, in its bar.
 */
import { useRoute, useRouter } from "vue-router";
import { useStrings, useTranslationsLoaded } from "./composables/strings";
import { computed, inject, ref } from "vue";
import { DOOR, followInHomeAssistant, NARROW, PORTAL, useHass } from "./hass";
import { leavePanel } from "./history";
import { directionOf } from "./language";
import SpookGhost from "./components/SpookGhost.vue";
import XraySearch from "./components/xray/XraySearch.vue";
import { XRAY_ICON } from "./spook-icons";

const t = useStrings();
const hass = useHass();
const loaded = useTranslationsLoaded();
const route = useRoute();
// Body, when there is no element to hold them, like in the tests.
const portal = inject<HTMLElement | string>(PORTAL, "body");
const router = useRouter();
const door = inject(DOOR, "spook");
const narrow = inject(NARROW, ref(false));

// Where the gear that opens the panel is.
const INTEGRATION_PATH = "/config/integrations/integration/spook";

// Whether the panel has an item in the sidebar, by Spook's setting and what
// an administrator changed in Home Assistant. Then it is a page of the
// sidebar, not a page under Settings: it offers the button that opens a
// hidden sidebar, and there is no way back to go.
const inSidebar = computed(() => {
  const panel = hass.value.panels?.spook;
  return Boolean(panel?.title) && panel?.show_in_sidebar !== false;
});

// Whether to offer the button that opens the sidebar. The same rule as
// `ha-menu-button`, which Home Assistant puts on its own pages: the sidebar
// is folded away, by a narrow window or by the choice of who is looking. In
// kiosk mode, and in an app with a sidebar of its own, there is no button.
const showMenuButton = computed(() => {
  const { dockedSidebar, kioskMode, auth } = hass.value;
  if (kioskMode || auth?.external?.config.hasSidebar) {
    return false;
  }

  return narrow.value || dockedSidebar === "always_hidden";
});

const groups = [
  {
    key: "home",
    icon: "i-mdi-home-outline",
    pages: [
      { key: "overview", path: "/" },
      { key: "timeline", path: "/home/timeline" },
    ],
  },
  {
    key: "repairs",
    icon: "i-mdi-wrench-outline",
    pages: [
      { key: "findings", path: "/repairs/findings" },
      { key: "checks", path: "/repairs/checks" },
    ],
  },
  { key: "xray", icon: XRAY_ICON, pages: [{ key: "xray", path: "/xray" }] },
  {
    key: "tools",
    icon: "i-mdi-tools",
    pages: [
      { key: "icons", path: "/tools/icons" },
      { key: "sessions", path: "/tools/sessions" },
      { key: "export", path: "/tools/export" },
    ],
  },
  {
    key: "settings",
    icon: "i-mdi-cog-outline",
    pages: [
      { key: "settings", path: "/settings" },
      { key: "agents", path: "/settings/agents" },
    ],
  },
] as const;

const group = computed(
  () =>
    groups.find(({ pages }) =>
      pages.some(
        ({ path }) => route.path === path || route.path.startsWith(path + "/"),
      ),
    ) ?? groups[0],
);

const tabs = computed(() =>
  groups.map(({ key, icon, pages }) => ({
    label: t(`shell.tabs.${key}`),
    icon,
    value: pages[0].path,
  })),
);

const isXray = computed(
  () => route.path === "/xray" || route.path.startsWith("/xray/"),
);

const tabStyle = {
  root: "max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-10",
  list: "max-sm:grid max-sm:grid-cols-5 max-sm:rounded-none max-sm:border-t max-sm:border-default max-sm:bg-default max-sm:pb-[env(safe-area-inset-bottom)]",
  trigger:
    "max-sm:min-h-12 max-sm:min-w-0 max-sm:flex-col max-sm:gap-0.5 max-sm:px-0 text-xs",
};

const tab = computed({
  get: () => group.value.pages[0].path,
  set: (path: string) => void router.push(path),
});

const openSpook = (event: MouseEvent) => followInHomeAssistant(event, "/spook");

const back = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (window.parent !== window && leavePanel(window.parent, INTEGRATION_PATH)) {
    event.preventDefault();
  }
};

// Home Assistant listens for this event on the panel's element.
const openSidebar = (event: MouseEvent) => {
  event.currentTarget?.dispatchEvent(
    new Event("hass-toggle-menu", { bubbles: true, composed: true }),
  );
};
</script>

<template>
  <UApp :portal="portal" :dir="directionOf(hass)">
    <div
      class="bg-muted text-default"
      :class="isXray ? 'flex min-h-dvh flex-col lg:h-dvh' : 'min-h-dvh'"
    >
      <header
        v-if="door === 'xray'"
        class="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2.5 border-b border-default bg-default px-2 sm:px-4"
        data-xray-bar
      >
        <UButton
          v-if="showMenuButton"
          icon="i-mdi-menu"
          variant="ghost"
          color="neutral"
          :aria-label="
            loaded
              ? t('xray.open_sidebar')
              : hass.localize('ui.sidebar.sidebar_toggle')
          "
          @click="openSidebar"
        />
        <UIcon :name="XRAY_ICON" class="ms-1.5 size-5.5 text-primary" />
        <template v-if="loaded">
          <span
            class="font-display text-lg font-bold tracking-tight text-highlighted"
          >
            {{ t("xray.title") }}
          </span>
          <span class="text-[13px] text-dimmed max-lg:hidden">
            {{ t("xray.by_spook") }}
          </span>
          <XraySearch class="ms-1 w-full max-w-md flex-1 sm:ms-4" />
        </template>
        <!-- Narrow, the ghost alone says where it goes: the search needs the room. -->
        <UButton
          v-if="loaded"
          href="/spook"
          external
          color="neutral"
          variant="outline"
          class="ms-auto shrink-0"
          :label="t('xray.open_spook')"
          :ui="{ label: 'max-sm:sr-only' }"
          @click="openSpook"
        >
          <template #leading>
            <SpookGhost
              :light="!hass.themes.darkMode"
              mood="happy"
              :size="20"
            />
          </template>
        </UButton>
      </header>

      <header
        v-else
        class="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b border-default bg-default px-2 sm:px-4"
      >
        <UButton
          v-if="inSidebar && showMenuButton"
          icon="i-mdi-menu"
          variant="ghost"
          color="neutral"
          :aria-label="
            loaded
              ? t('shell.open_sidebar')
              : hass.localize('ui.sidebar.sidebar_toggle')
          "
          data-open-sidebar
          @click="openSidebar"
        />
        <UButton
          v-else-if="!inSidebar"
          :href="INTEGRATION_PATH"
          external
          icon="i-mdi-arrow-left"
          :ui="{ leadingIcon: 'rtl:-scale-x-100' }"
          variant="ghost"
          color="neutral"
          :aria-label="loaded ? t('shell.back') : undefined"
          @click="back"
        />
        <span
          class="font-display text-lg font-bold tracking-tight text-highlighted"
        >
          Spook
        </span>
        <XraySearch
          v-if="loaded && isXray"
          align="end"
          class="ms-auto w-full max-w-sm"
        />
      </header>

      <template v-if="loaded">
        <div
          v-if="door === 'spook'"
          class="mx-auto w-full max-w-230 shrink-0 sm:px-8 sm:pt-4 sm:pb-3 xl:max-w-300 2xl:max-w-360"
        >
          <UTabs
            v-model="tab"
            :items="tabs"
            :content="false"
            size="sm"
            class="w-full sm:w-fit"
            :ui="tabStyle"
          />
        </div>

        <main
          :class="
            isXray
              ? [
                  'flex min-h-0 flex-1 flex-col',
                  { 'max-sm:pb-20': door === 'spook' },
                ]
              : 'mx-auto max-w-230 px-4 pt-4 pb-20 sm:px-8 sm:pb-14 xl:max-w-300 2xl:max-w-360'
          "
        >
          <nav
            v-if="group.pages.length > 1"
            :aria-label="t(`shell.tabs.${group.key}`)"
            class="mb-4 flex flex-wrap gap-2"
          >
            <UButton
              v-for="page in group.pages"
              :key="page.path"
              :to="page.path"
              color="neutral"
              variant="ghost"
              active-variant="soft"
              exact
            >
              {{ t(`shell.tabs.${page.key}`) }}
            </UButton>
          </nav>

          <header v-if="route.path === '/'" class="mb-5">
            <h1
              class="mb-1 text-[28px] leading-tight font-bold text-highlighted"
            >
              {{ t("shell.greeting") }}
            </h1>
            <p class="text-sm text-muted">{{ t("shell.tagline") }}</p>
          </header>

          <RouterView />
        </main>
      </template>
    </div>
  </UApp>
</template>
