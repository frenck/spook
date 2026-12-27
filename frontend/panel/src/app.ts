/** The Vue app of the panel, mounted by the `<spook-panel>` element. */
import ui from "@nuxt/ui/vue-plugin";
import type { HomeAssistant } from "@spook/shared/hass";
import { createApp, ref, shallowRef } from "vue";
import { createRouter, createWebHashHistory } from "vue-router";
import { routes } from "./routes";
import App from "./App.vue";
import { DOOR, HASS, NARROW, PORTAL, type Door } from "./hass";
import { createHomeAssistantHistory } from "./history";
import { followLanguage } from "./language";
import { followTheme, withShownMode } from "./theme";

export interface SpookPanelApp {
  /** Hands the app the newest `hass`, which Home Assistant sends often. */
  setHass(hass: HomeAssistant): void;
  /** Whether Home Assistant shows the panel narrow, its sidebar folded away. */
  setNarrow(narrow: boolean): void;
  unmount(): void;
}

export const createSpookPanel = (
  element: HTMLElement,
  hass: HomeAssistant,
  /** Where Home Assistant shows the panel, `/spook` or `/xray`. */
  prefix?: string,
  /** Which door it was opened by. */
  door: Door = "spook",
  narrow = false,
): SpookPanelApp => {
  const current = shallowRef(withShownMode(hass));
  const isNarrow = ref(narrow);
  // Behind X-ray's door, the panel's pages are X-ray's, at its address.
  const inside = door === "xray" ? "/xray" : "/";

  // In Home Assistant, the page goes in the main window's URL, which
  // outlives the iframe. On its own, like in `npm run dev`, in the hash.
  const mainWindow = window.parent === window ? undefined : window.parent;
  const followed =
    mainWindow?.customPanel && prefix
      ? createHomeAssistantHistory(mainWindow, prefix, inside)
      : undefined;

  const router = createRouter({
    history: followed?.history ?? createWebHashHistory(),
    routes,
  });
  const stopFollowing = followed?.follow(router);
  if (door === "xray") {
    // X-ray alone: the rest of the panel is behind Spook's own door.
    router.beforeEach((to) =>
      to.path === "/xray" || to.path.startsWith("/xray/") ? true : "/xray",
    );
    if (!followed) {
      void router.replace("/xray");
    }
  }

  // What Nuxt UI puts on top of the page, like the toasts, goes in here
  // rather than in `body`. Home Assistant empties `body` when the panel
  // goes, before the app unmounts, and Vue cannot take out what is already
  // gone.
  const root = document.createElement("div");
  const portal = document.createElement("div");
  portal.dataset.portal = "";
  element.replaceChildren(root, portal);

  const app = createApp(App)
    .use(router)
    .use(ui)
    .provide(HASS, current)
    .provide(DOOR, door)
    .provide(NARROW, isNarrow)
    .provide(PORTAL, portal);
  const stopTheme = followTheme(current);
  const stopLanguage = followLanguage(current);
  app.mount(root);

  return {
    setHass(next) {
      current.value = withShownMode(next);
    },
    setNarrow(next) {
      isNarrow.value = next;
    },
    unmount() {
      stopFollowing?.();
      stopTheme();
      stopLanguage();
      app.unmount();
      element.replaceChildren();
    },
  };
};
