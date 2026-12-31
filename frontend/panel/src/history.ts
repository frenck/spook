/**
 * The panel's address, kept in the main window's URL.
 *
 * Home Assistant writes the panel into an iframe of its own, without an
 * address of its own: whatever the iframe keeps is gone when Home Assistant
 * makes it again, on a reload or after the panel was away for a while. The
 * main window's URL is what survives, and what back and forward move
 * through. So the page lives there, `/spook/repairs/checks`, and the panel follows it.
 *
 * The same panel has a second door, X-ray's own item in the sidebar, at
 * `/xray`. Behind it the panel shows X-ray alone, at its own address, so
 * `/xray` in the main window is `/xray` in the panel too, and a link inside
 * X-ray means the same behind either door.
 */
import {
  createMemoryHistory,
  type Router,
  type RouterHistory,
} from "vue-router";

/** The parts of the main window the panel reads and listens to. */
export type MainWindow = Pick<
  Window,
  | "location"
  | "history"
  | "addEventListener"
  | "removeEventListener"
  | "customPanel"
>;

/**
 * How the main window got to a page of the panel, kept in the state of its
 * history entry, so it outlives the iframe like the URL does.
 */
interface Visit {
  /** How many entries of the panel are behind this one. */
  steps: number;
  /** The path the panel was opened from, when Home Assistant knows it. */
  from?: string;
}

/** Home Assistant keeps the path behind every entry it makes in `from`. */
const visitOf = ({ history }: Pick<MainWindow, "history">): Visit => {
  const state = history.state as { from?: string; spook?: Visit } | null;
  return state?.spook ?? { steps: 0, from: state?.from };
};

export interface HomeAssistantHistory {
  history: RouterHistory;
  /** Follows the main window's back, forward and navigation. Returns the stop. */
  follow(router: Router): () => void;
}

export const createHomeAssistantHistory = (
  mainWindow: MainWindow,
  /** Where Home Assistant shows the panel, like `/spook`. */
  prefix: string,
  /**
   * The page of the panel at `prefix` itself. Overview, `/`, for Spook's
   * panel. For X-ray's door, `/xray`: the panel's pages there are the ones
   * under it, at the same address as in the main window.
   */
  inside = "/",
): HomeAssistantHistory => {
  const ownAddress = inside !== "/";

  /** The panel's page in the main window's URL, like `/repairs/checks?rule=x`. */
  const current = (): string | undefined => {
    const { pathname, search } = mainWindow.location;
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
      return undefined;
    }
    const rest = pathname.slice(prefix.length);
    return (ownAddress ? inside + rest : rest || "/") + search;
  };

  /** Moves the main window to a page of the panel, if it is not there yet. */
  const tell = (to: string, replace: boolean) => {
    const now = current();
    // Not on the panel anymore: a page that was still on its way in stays
    // out of the main window's URL.
    if (now === undefined || to === now) {
      return;
    }
    // A page outside this door has no address behind it.
    if (
      ownAddress &&
      to !== inside &&
      !to.startsWith(`${inside}/`) &&
      !to.startsWith(`${inside}?`)
    ) {
      return;
    }
    // Overview is the panel itself, `/spook`, not `/spook/`.
    const path = ownAddress
      ? prefix + to.slice(inside.length)
      : prefix + to.replace(/^\/(?=\?|$)/, "");
    const { steps, from } = visitOf(mainWindow);
    const spook: Visit = { steps: replace ? steps : steps + 1, from };
    mainWindow.customPanel?.navigate(path, { replace, data: { spook } });
  };

  // An href as the main window has it, so opening a link in a new tab lands
  // right: `/spook/repairs/checks`, or `/xray` behind X-ray's door.
  const history = createMemoryHistory(
    ownAddress ? prefix.slice(0, -inside.length) : prefix,
  );
  history.replace(current() ?? "/");

  const push = history.push.bind(history);
  const replace = history.replace.bind(history);
  history.push = (to, state) => {
    push(to, state);
    tell(to, false);
  };
  history.replace = (to, state) => {
    replace(to, state);
    tell(to, true);
  };

  const follow = (router: Router) => {
    const onChange = () => {
      const to = current();
      // Leaving the panel: Home Assistant takes it down.
      if (
        to === undefined ||
        router.resolve(to).fullPath === history.location
      ) {
        return;
      }
      void router.replace(to);
    };

    mainWindow.addEventListener("popstate", onChange);
    mainWindow.addEventListener("location-changed", onChange);
    return () => {
      mainWindow.removeEventListener("popstate", onChange);
      mainWindow.removeEventListener("location-changed", onChange);
    };
  };

  return { history, follow };
};

/**
 * Leaves the panel for `path`, the page of Home Assistant it is under. False
 * when the panel does not run in Home Assistant.
 *
 * Opened from that page, it goes back to it, past every page of the panel in
 * between. Otherwise that page takes the place of the panel, all of its
 * pages, so back goes to where the panel was opened from. Never as a new
 * entry: the back arrow of Home Assistant goes back in the history, so it
 * would land on the panel again, and the two arrows would go round forever.
 */
export const leavePanel = (
  mainWindow: Pick<MainWindow, "history" | "customPanel" | "addEventListener">,
  path: string,
): boolean => {
  const { customPanel } = mainWindow;
  if (!customPanel) {
    return false;
  }

  const { steps, from } = visitOf(mainWindow);
  if (from === path) {
    mainWindow.history.go(-(steps + 1));
    return true;
  }

  const takePlace = () => customPanel.navigate(path, { replace: true });
  if (steps === 0) {
    takePlace();
  } else {
    // Going back is not done until the main window says so.
    mainWindow.addEventListener("popstate", takePlace, { once: true });
    mainWindow.history.go(-steps);
  }
  return true;
};

/**
 * Sends an old link to X-ray's own address on to Spook's panel, `to`.
 *
 * While X-ray has no item in the sidebar, its address is still there, out
 * of the sidebar, for a bookmark or a link from before. X-ray is a tab of
 * Spook's panel at the same path under it, so `/xray/area/kitchen?lens=x`
 * goes to `/spook/xray/area/kitchen?lens=x`: the path, the query and the
 * hash as they were, still encoded. In place of the old address, so back
 * does not land on it again. Only from under `prefix`: Spook's own panel
 * never goes on, so nothing can go round.
 */
export const forwardOldLink = (
  mainWindow: Pick<MainWindow, "location" | "customPanel">,
  /** X-ray's own address, `/xray`. */
  prefix: string,
  /** Spook's panel, `/spook`. */
  to: string,
): void => {
  const { pathname, search, hash } = mainWindow.location;
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
    return;
  }
  mainWindow.customPanel?.navigate(`${to}${pathname}${search}${hash}`, {
    replace: true,
  });
};
