/**
 * The dashboard this browser opens on, while a page shows it.
 *
 * Kept in a cookie, which the panel shares with Home Assistant around it:
 * the panel runs on the same address, in an iframe of it.
 */
import {
  readBrowserDashboard,
  writeBrowserDashboard,
} from "@spook/shared/browser-dashboard";
import { ref } from "vue";

// Some browsers refuse cookies altogether, even to ask for them.
const read = (): string | undefined => {
  try {
    return readBrowserDashboard(document);
  } catch {
    return undefined;
  }
};

// The iframe of the panel has no address of its own. The window around it
// has Home Assistant's, and that says whether the cookie needs HTTPS.
const secure = (): boolean => window.parent.location.protocol === "https:";

export const useBrowserDashboard = () => {
  const dashboard = ref(read());

  /**
   * Picks the dashboard this browser opens on, or forgets it with
   * undefined. False when the browser did not keep it.
   */
  const pick = (path: string | undefined): boolean => {
    let kept: boolean;
    try {
      kept = writeBrowserDashboard(document, path, secure());
    } catch {
      kept = false;
    }

    // What the browser holds now, whether it kept the pick or not.
    dashboard.value = read();
    return kept;
  };

  return { dashboard, pick };
};
