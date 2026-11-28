/** The Vue app of the panel, mounted by the `<spook-panel>` element. */
import ui from "@nuxt/ui/vue-plugin";
import type { HomeAssistant } from "@spook/shared/hass";
import { createApp, shallowRef } from "vue";
import { createRouter, createWebHashHistory } from "vue-router";
import { routes } from "vue-router/auto-routes";
import App from "./App.vue";
import { HASS, PORTAL } from "./hass";
import { followTheme } from "./theme";

export interface SpookPanelApp {
  /** Hands the app the newest `hass`, which Home Assistant sends often. */
  setHass(hass: HomeAssistant): void;
  unmount(): void;
}

export const createSpookPanel = (
  element: HTMLElement,
  hass: HomeAssistant,
): SpookPanelApp => {
  const current = shallowRef(hass);

  const router = createRouter({
    // In the hash, so the panel's own pages never collide with the URL
    // Home Assistant shows for it.
    history: createWebHashHistory(),
    routes,
  });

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
    .provide(PORTAL, portal);
  const stopTheme = followTheme(current);
  app.mount(root);

  return {
    setHass(next) {
      current.value = next;
    },
    unmount() {
      stopTheme();
      app.unmount();
      element.replaceChildren();
    },
  };
};
