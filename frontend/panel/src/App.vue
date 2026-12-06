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
import { computed, inject, nextTick, ref, useTemplateRef } from "vue";
import { DOOR, NARROW, navigateInHomeAssistant, PORTAL, useHass } from "./hass";
import SpookGhost from "./components/SpookGhost.vue";
import XraySearch from "./components/xray/XraySearch.vue";
import { ICONS_ICON, XRAY_ICON } from "./spook-icons";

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
// sidebar, not a page under Settings: narrow, it offers the button that
// opens the sidebar, and there is no way back to go.
const inSidebar = computed(() => {
  const panel = hass.value.panels?.spook;
  return Boolean(panel?.title) && panel?.show_in_sidebar !== false;
});

const tabs = computed(() => [
  {
    label: t("shell.tabs.overview"),
    icon: "i-mdi-view-dashboard-outline",
    value: "/",
  },
  {
    label: t("shell.tabs.timeline"),
    icon: "i-mdi-chart-timeline-variant",
    value: "/timeline",
  },
  {
    label: t("shell.tabs.things"),
    icon: "i-mdi-home-search-outline",
    value: "/things",
  },
  {
    label: t("shell.tabs.xray"),
    icon: XRAY_ICON,
    value: "/xray",
  },
  {
    label: t("shell.tabs.repairs"),
    icon: "i-mdi-wrench-outline",
    value: "/repairs",
  },
  {
    label: t("shell.tabs.rules"),
    icon: "i-mdi-tune-variant",
    value: "/rules",
  },
  {
    label: t("shell.tabs.exclusions"),
    icon: "i-mdi-label-off-outline",
    value: "/exclusions",
  },
  {
    label: t("shell.tabs.sidebar"),
    icon: "i-mdi-page-layout-sidebar-left",
    value: "/sidebar",
  },
  {
    label: t("shell.tabs.icons"),
    icon: ICONS_ICON,
    value: "/icons",
  },
  {
    label: t("shell.tabs.sessions"),
    icon: "i-mdi-account-key-outline",
    value: "/sessions",
  },
  {
    label: t("shell.tabs.browser"),
    icon: "i-mdi-tablet-dashboard",
    value: "/browser",
  },
  {
    label: t("shell.tabs.settings"),
    icon: "i-mdi-cog-outline",
    value: "/settings",
  },
]);

const isXray = computed(
  () => route.path === "/xray" || route.path.startsWith("/xray/"),
);

const shell = useTemplateRef<HTMLElement>("shell");

// X-ray and the other pages put the tabs in another place, so between them
// the tabs are drawn anew. Whoever was on a tab, like with the arrow keys,
// lands on the selected one again, and the next arrow goes on from there.
const switchTo = async (path: string) => {
  const focused = document.activeElement;
  const onTabs =
    focused instanceof HTMLElement &&
    shell.value?.contains(focused) === true &&
    focused.closest("[role=tablist]") !== null;

  await router.push(path);
  if (!onTabs || focused.isConnected) {
    return;
  }

  await nextTick();
  shell.value
    ?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
    ?.focus();
};

const tab = computed({
  // Inside a room of X-ray, the X-ray tab stays the one selected.
  get: () => (isXray.value ? "/xray" : route.path),
  set: (path: string) => void switchTo(path),
});

/** A link that goes to a page of Home Assistant, in the main window. */
const goTo = (path: string) => (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(path)) {
    event.preventDefault();
  }
};

const back = goTo(INTEGRATION_PATH);
const openSpook = goTo("/spook");

// Narrow, Home Assistant folds its sidebar away, and a panel in the sidebar
// offers the button that opens it. Home Assistant listens for this event on
// the panel's element.
const openSidebar = (event: MouseEvent) => {
  event.currentTarget?.dispatchEvent(
    new Event("hass-toggle-menu", { bubbles: true, composed: true }),
  );
};
</script>

<template>
  <UApp :portal="portal">
    <div
      ref="shell"
      class="bg-muted text-default"
      :class="isXray ? 'flex min-h-dvh flex-col lg:h-dvh' : 'min-h-dvh'"
    >
      <header
        v-if="door === 'xray'"
        class="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2.5 border-b border-default bg-default px-2 sm:px-4"
        data-xray-bar
      >
        <UButton
          v-if="narrow"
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
          v-if="inSidebar && narrow"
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
        <!-- X-ray: the tabs stay in their column, the page gets the rest. -->
        <main v-if="isXray" class="flex min-h-0 flex-1 flex-col">
          <div v-if="door === 'spook'" class="shrink-0 border-b border-default">
            <div class="mx-auto flex max-w-230 px-4 py-3 sm:px-8">
              <UTabs
                v-model="tab"
                :items="tabs"
                :content="false"
                size="sm"
                class="w-full sm:w-auto"
                :ui="{ label: 'max-sm:sr-only' }"
              />
            </div>
          </div>
          <RouterView />
        </main>

        <main v-else class="mx-auto max-w-230 px-4 pt-7 pb-14 sm:px-8">
          <div
            class="mb-5 flex flex-wrap items-end justify-between gap-x-3 gap-y-4"
          >
            <div>
              <h1
                class="mb-1 text-[28px] leading-tight font-bold text-highlighted"
              >
                {{ t("shell.greeting") }}
              </h1>
              <p class="text-sm text-muted">{{ t("shell.tagline") }}</p>
            </div>
            <UTabs
              v-model="tab"
              :items="tabs"
              :content="false"
              size="sm"
              class="w-full sm:w-auto"
              :ui="{ label: 'max-sm:sr-only' }"
            />
          </div>

          <RouterView />
        </main>
      </template>
    </div>
  </UApp>
</template>
