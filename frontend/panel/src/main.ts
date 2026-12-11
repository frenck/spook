/**
 * The entry Home Assistant loads: the `<spook-panel>` element.
 *
 * Home Assistant runs the panel in an iframe of its own, creates this
 * element in it, and hands it `hass` whenever anything changes. The element
 * passes that on to the Vue app, which it mounts once it is on the page.
 */
// Built into `spook-panel.css` next to this file, which the element links
// below. A build does not link it by itself: there is no page to link it in.
import "./assets/main.css";
import type { HomeAssistant } from "@spook/shared/hass";
import { createSpookPanel, type SpookPanelApp } from "./app";
import { forwardOldLink } from "./history";

/** The stylesheet next to this file, with the same query string. */
const stylesheetUrl = (): string => {
  const entry = new URL(import.meta.url);
  const stylesheet = new URL("spook-panel.css", entry);
  stylesheet.search = entry.search;
  return stylesheet.href;
};

export class SpookPanelElement extends HTMLElement {
  private _hass?: HomeAssistant;

  private _app?: SpookPanelApp;

  set hass(hass: HomeAssistant) {
    this._hass = hass;
    this._app?.setHass(hass);
    this._mount();
  }

  get hass(): HomeAssistant | undefined {
    return this._hass;
  }

  private _narrow = false;

  // Home Assistant sets these too. The panel lays itself out by the width
  // of the iframe. `narrow` says the sidebar is folded away, which X-ray's
  // own door needs to offer a way to open it. From `route` it takes where it
  // lives, `/spook` or `/xray`; the page itself it reads from the main
  // window's URL, as `route` leaves out the query. From `panel` it takes
  // which door it was opened by, and whether that door only sends an old
  // link on: X-ray's address while it has no item in the sidebar.
  route?: { prefix?: string };
  panel?: { config?: { page?: string; forward?: string } };

  private _forwarded = false;

  set narrow(narrow: boolean) {
    this._narrow = narrow;
    this._app?.setNarrow(narrow);
  }

  get narrow(): boolean {
    return this._narrow;
  }

  connectedCallback(): void {
    this._mount();
  }

  disconnectedCallback(): void {
    this._app?.unmount();
    this._app = undefined;
  }

  private _mount(): void {
    if (this._app || this._forwarded || !this.isConnected || !this._hass) {
      return;
    }

    // A door that only sends an old link on shows nothing itself: Home
    // Assistant opens Spook's panel in its place.
    const forward = this.panel?.config?.forward;
    const mainWindow = window.parent === window ? undefined : window.parent;
    if (forward && mainWindow) {
      this._forwarded = true;
      forwardOldLink(mainWindow, this.route?.prefix ?? "/xray", forward);
      return;
    }

    // In `npm run dev`, Vite puts the styles on the page itself.
    if (
      !import.meta.env.DEV &&
      !document.querySelector("link[data-spook-panel]")
    ) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = stylesheetUrl();
      link.dataset.spookPanel = "";
      document.head.append(link);
    }

    this._app = createSpookPanel(
      this,
      this._hass,
      this.route?.prefix,
      this.panel?.config?.page === "xray" ? "xray" : "spook",
      this._narrow,
    );
  }
}

if (!customElements.get("spook-panel")) {
  customElements.define("spook-panel", SpookPanelElement);
}
