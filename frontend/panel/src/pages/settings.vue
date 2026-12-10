<script setup lang="ts">
/**
 * Settings: what you can switch about Spook, in six parts. Spook's own
 * settings, what it skips, what is outside and the sidebar hold for
 * everybody, the code editor for the signed in user alone, This browser for
 * the browser the panel is open in alone.
 *
 * A link can open on a part, like `/settings?section=skipped`. The old
 * Exclusions and This browser tabs land there too.
 */
import {
  onBeforeUnmount,
  onMounted,
  provide,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import BrowserSettings from "../components/BrowserSettings.vue";
import CodeEditorSettings from "../components/CodeEditorSettings.vue";
import ExclusionList from "../components/ExclusionList.vue";
import OutsideSettings from "../components/OutsideSettings.vue";
import OwnSettings from "../components/OwnSettings.vue";
import SidebarSettings from "../components/SidebarSettings.vue";
import SettingsSection from "../components/SettingsSection.vue";
import { SETTINGS, useSpookSettings } from "../composables/settings";
import { useStrings } from "../composables/strings";

provide(SETTINGS, useSpookSettings());

const t = useStrings();
const route = useRoute();
const router = useRouter();

const SECTIONS = [
  { key: "spook", icon: "i-mdi-cog-outline" },
  { key: "skipped", icon: "i-mdi-ghost-off-outline" },
  { key: "outside", icon: "i-mdi-tree-outline" },
  { key: "sidebar", icon: "i-mdi-page-layout-sidebar-left" },
  { key: "code_editor", icon: "i-mdi-code-braces" },
  { key: "browser", icon: "i-mdi-tablet-dashboard" },
] as const;

type Section = (typeof SECTIONS)[number]["key"];

const page = useTemplateRef<HTMLElement>("page");

const sectionElement = (section: unknown) =>
  SECTIONS.some(({ key }) => key === section)
    ? page.value?.querySelector<HTMLElement>(`[data-section="${section}"]`)
    : undefined;

// The parts above the one asked for fill in as Home Assistant answers, and
// push it down. It stays in view until somebody scrolls or types, or a few
// seconds went by.
let stopFollowing: (() => void) | undefined;

const follow = (element: HTMLElement) => {
  stopFollowing?.();
  if (typeof ResizeObserver === "undefined" || !page.value) {
    return;
  }

  const observer = new ResizeObserver(() =>
    element.scrollIntoView?.({ block: "start" }),
  );
  observer.observe(page.value);

  const INTERRUPTIONS = ["wheel", "touchstart", "keydown", "pointerdown"];
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const type of INTERRUPTIONS) {
      window.removeEventListener(type, stop);
    }
    stopFollowing = undefined;
  };
  const timer = setTimeout(stop, 5000);
  for (const type of INTERRUPTIONS) {
    window.addEventListener(type, stop, { passive: true });
  }
  stopFollowing = stop;
};

/** Scrolls to a part, and puts the focus on its heading. */
const show = (section: unknown) => {
  const element = sectionElement(section);
  if (!element) {
    return;
  }

  element.scrollIntoView?.({ block: "start" });
  element.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  follow(element);
};

onMounted(() => show(route.query.section));
onBeforeUnmount(() => stopFollowing?.());

// Like when an old Exclusions link opens while Settings is open already.
watch(
  () => route.query.section,
  (section) => show(section),
);

const linkTo = (section: Section) =>
  router.resolve({ path: "/settings", query: { section } }).href;

const jump = (section: Section, event: MouseEvent) => {
  // A click with a modifier is somebody opening a new tab: leave it be.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }

  event.preventDefault();
  if (route.query.section === section) {
    show(section);
    return;
  }
  void router.replace({ path: "/settings", query: { section } });
};
</script>

<template>
  <div ref="page" class="flex flex-col gap-4">
    <p class="text-sm text-muted">{{ t("settings_page.intro") }}</p>

    <nav
      :aria-label="t('settings_page.sections.jump')"
      class="sticky top-14 z-[5] -mx-4 flex gap-2 overflow-x-auto bg-muted px-4 py-2 sm:-mx-8 sm:px-8"
      data-jump
    >
      <UButton
        v-for="section in SECTIONS"
        :key="section.key"
        :href="linkTo(section.key)"
        :icon="section.icon"
        size="sm"
        color="neutral"
        variant="outline"
        class="shrink-0"
        :data-jump-to="section.key"
        @click="jump(section.key, $event)"
      >
        {{ t(`settings_page.sections.${section.key}.title`) }}
      </UButton>
    </nav>

    <div class="flex flex-col gap-10">
      <SettingsSection
        section="spook"
        :title="t('settings_page.sections.spook.title')"
        :intro="t('settings_page.sections.spook.intro')"
      >
        <OwnSettings />
      </SettingsSection>

      <SettingsSection
        section="skipped"
        :title="t('settings_page.sections.skipped.title')"
        :intro="t('settings_page.sections.skipped.intro')"
      >
        <ExclusionList />
      </SettingsSection>

      <SettingsSection
        section="outside"
        :title="t('settings_page.sections.outside.title')"
        :intro="t('settings_page.sections.outside.intro')"
      >
        <OutsideSettings />
      </SettingsSection>

      <SettingsSection
        section="sidebar"
        :title="t('settings_page.sections.sidebar.title')"
        :intro="t('sidebar_page.intro')"
      >
        <SidebarSettings />
      </SettingsSection>

      <SettingsSection
        section="code_editor"
        :title="t('settings_page.sections.code_editor.title')"
        :intro="t('settings_page.sections.code_editor.intro')"
      >
        <CodeEditorSettings />
      </SettingsSection>

      <SettingsSection
        section="browser"
        :title="t('settings_page.sections.browser.title')"
        :intro="t('browser_page.intro')"
      >
        <BrowserSettings />
      </SettingsSection>
    </div>
  </div>
</template>
