/**
 * The panel's address, kept in the main window's URL.
 *
 * Home Assistant writes the panel into an iframe of its own, without an
 * address of its own: whatever the iframe keeps is gone when Home Assistant
 * makes it again, on a reload or after the panel was away for a while. The
 * main window's URL is what survives, and what back and forward move
 * through. So the page lives there, `/spook/rules`, and the panel follows it.
 */
import {
  createMemoryHistory,
  type Router,
  type RouterHistory,
} from "vue-router";

/** The parts of the main window the panel reads and listens to. */
export type MainWindow = Pick<
  Window,
  "location" | "addEventListener" | "removeEventListener" | "customPanel"
>;

export interface HomeAssistantHistory {
  history: RouterHistory;
  /** Follows the main window's back, forward and navigation. Returns the stop. */
  follow(router: Router): () => void;
}

export const createHomeAssistantHistory = (
  mainWindow: MainWindow,
  prefix: string,
): HomeAssistantHistory => {
  /** The panel's page in the main window's URL, like `/rules?rule=x`. */
  const current = (): string | undefined => {
    const { pathname, search } = mainWindow.location;
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
      return undefined;
    }
    return (pathname.slice(prefix.length) || "/") + search;
  };

  /** Moves the main window to a page of the panel, if it is not there yet. */
  const tell = (to: string, replace: boolean) => {
    if (to === current()) {
      return;
    }
    // Overview is the panel itself, `/spook`, not `/spook/`.
    const path = prefix + to.replace(/^\/(?=\?|$)/, "");
    mainWindow.customPanel?.navigate(path, { replace });
  };

  // An href with the prefix, so opening a link in a new tab lands right.
  const history = createMemoryHistory(prefix);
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
