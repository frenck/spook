<script setup lang="ts">
/**
 * The shell around every page: the bar on top, the greeting, the tabs.
 */
import { useRoute, useRouter } from "vue-router";
import { useStrings, useTranslationsLoaded } from "./composables/strings";
import { computed, inject } from "vue";
import { navigateInHomeAssistant, PORTAL } from "./hass";

const t = useStrings();
const loaded = useTranslationsLoaded();
const route = useRoute();
// Body, when there is no element to hold them, like in the tests.
const portal = inject<HTMLElement | string>(PORTAL, "body");
const router = useRouter();

// Where the gear that opens the panel is.
const INTEGRATION_PATH = "/config/integrations/integration/spook";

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

const tab = computed({
  get: () => route.path,
  set: (path: string) => void router.push(path),
});

const back = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(INTEGRATION_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <UApp :portal="portal">
    <div class="min-h-dvh bg-muted text-default">
      <header
        class="sticky top-0 z-10 flex h-14 items-center gap-2 border-b border-default bg-default px-2 sm:px-4"
      >
        <UButton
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
      </header>

      <main v-if="loaded" class="mx-auto max-w-230 px-4 pt-7 pb-14 sm:px-8">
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
    </div>
  </UApp>
</template>
